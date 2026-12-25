// dash-platform-deploy command line. Human-readable progress goes to stderr; the result goes to
// stdout as JSON (with --json) or as a short summary.

import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ConfigError, dashToCredits, loadProjectConfig, validateConfig, type Network, type ProjectConfig } from './config.js';
import * as commands from './commands.js';
import { DeployError } from './deploy.js';
import { createDeployKey, listKeys, revokeKey } from './keys.js';
import { CredentialError, loadCredentials } from './platform.js';
import { SiteError } from './site.js';

const USAGE = `dash-platform-deploy: publish a static website to Dash Platform

Usage
  dash-platform-deploy init [--name <label>] [--network testnet|mainnet] [--dir <folder>] [--build <command>]
  dash-platform-deploy validate [folder]            check the folder offline: secrets, limits, links
  dash-platform-deploy estimate [folder]            what a deploy would upload and cost
  dash-platform-deploy deploy [folder]              publish (asks before paying; --yes in CI)
  dash-platform-deploy status                       what the name points at now
  dash-platform-deploy verify [folder]              read the site back from Platform and check every file
  dash-platform-deploy key create --identity-file <file> --budget <DASH> --expires <days> --out <file>
  dash-platform-deploy key list [--identity <id>]
  dash-platform-deploy key revoke --identity-file <file> --key-id <n>

Options
  --name <label>          DPNS name, e.g. alice for alice.dash (or "name" in dash-platform-deploy.json)
  --network <net>         testnet (default) or mainnet
  --config <file>         settings file (default ./dash-platform-deploy.json)
  --build                 run the "build" command from the settings before publishing
  --max-cost <DASH>       refuse or stop a deploy that would spend more (required on mainnet)
  --dry-run               do everything except pay
  --force                 publish even when the name already shows exactly this content
  --prune                 after publishing, delete chunks of releases before the one replaced
  --yes                   do not ask before paying (for CI)
  --json                  print the result as JSON
  --key-file <file>       deploy key written by "key create"
  --identity-file <file>  identity JSON with keys (as dash-bridge writes); its HIGH key signs

Environment
  DASH_IDENTITY_ID, DASH_PRIVATE_KEY   identity and WIF of its signing key, instead of a file

Keys never appear in output. Paid operations ask first unless --yes is given.
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    network: { type: 'string' },
    config: { type: 'string' },
    dir: { type: 'string' },
    build: { type: 'boolean', default: false },
    'build-command': { type: 'string' },
    'max-cost': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    prune: { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
    json: { type: 'boolean', default: false },
    'key-file': { type: 'string' },
    'identity-file': { type: 'string' },
    identity: { type: 'string' },
    budget: { type: 'string' },
    expires: { type: 'string' },
    out: { type: 'string' },
    'key-id': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const log = (line: string): void => console.error(line);

function print(value: unknown): void {
  const json = JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
  console.log(json);
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

function context(config: ProjectConfig, folder?: string): commands.Context {
  const network = (values.network ?? config.network ?? 'testnet') as Network;
  if (network !== 'testnet' && network !== 'mainnet') throw new ConfigError('--network must be testnet or mainnet');
  return {
    config,
    network,
    directory: folder ?? values.dir ?? config.directory ?? 'dist',
    ...(values.name ?? config.name ? { name: (values.name ?? config.name) as string } : {}),
    log,
  };
}

async function main(): Promise<number> {
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  if (command === 'init') {
    const config = validateConfig({
      name: values.name ?? 'yourname',
      network: (values.network ?? 'testnet') as Network,
      directory: values.dir ?? 'dist',
      ...(values['build-command'] ? { build: values['build-command'] } : {}),
      exclude: [],
      elsewhere: [],
    });
    const file = commands.init(process.cwd(), config);
    log(`wrote ${file}; set "name" to a DPNS name you own`);
    return 0;
  }

  const { config } = loadProjectConfig(values.config);
  const ctx = context(config, positionals[1]);

  switch (command) {
    case 'validate': {
      const result = await commands.validate(ctx);
      print(result);
      return result.ok ? 0 : 2;
    }
    case 'estimate':
      print(await commands.estimate(ctx));
      return 0;
    case 'deploy': {
      if (values.build) commands.runBuild(config.build, log);
      const result = await commands.deploy(ctx, {
        yes: values.yes,
        dryRun: values['dry-run'],
        force: values.force,
        prune: values.prune || undefined,
        ...(values['max-cost'] ? { maxCost: values['max-cost'] } : {}),
        ...(values['key-file'] ? { keyFile: values['key-file'] } : {}),
        ...(values['identity-file'] ? { identityFile: values['identity-file'] } : {}),
        ...(process.stdin.isTTY ? { confirm } : {}),
      });
      print(result);
      if (result.status === 'published') log(`\n${result.url}`);
      return result.status === 'published' && result.verified === false ? 3 : 0;
    }
    case 'status':
      print(await commands.status(ctx));
      return 0;
    case 'verify': {
      const result = await commands.verify(ctx, positionals[1] !== undefined || values.dir !== undefined);
      print(result);
      return result.ok ? 0 : 3;
    }
    case 'key':
      return await keyCommand(ctx.network);
    default:
      throw new ConfigError(`unknown command "${command}"; run dash-platform-deploy --help`);
  }
}

async function keyCommand(network: Network): Promise<number> {
  const sub = positionals[1];
  if (sub === 'create') {
    const identityFile = values['identity-file'] ?? fail('key create needs --identity-file (with the MASTER key)');
    const budgetCredits = dashToCredits(values.budget ?? fail('key create needs --budget <DASH>'), '--budget');
    const days = Number(values.expires ?? fail('key create needs --expires <days>'));
    if (!Number.isFinite(days) || days <= 0 || days > 3650) throw new ConfigError('--expires must be a number of days between 1 and 3650');
    const out = values.out ?? fail('key create needs --out <file>');
    if (!values.yes && process.stdin.isTTY) {
      const ok = await confirm(`Add a deploy key to the identity on ${network}, limited to Dash Sites, ${values.budget} DASH, ${days} days? This costs a small fee. [y/N] `);
      if (!ok) throw new DeployError('cancelled', 'cancelled');
    } else if (!values.yes) throw new ConfigError('pass --yes to add the key without a prompt');
    const created = await createDeployKey({ identityFile, network, budgetCredits, expiresAt: Date.now() + days * 86_400_000, out });
    print({ ...created, keyFile: out, note: 'store the key file as a secret (e.g. the DASH_PRIVATE_KEY GitHub secret holds its privateKeyWif); never commit it' });
    return 0;
  }
  if (sub === 'list') {
    const identityId = values.identity ?? (values['identity-file'] || values['key-file'] ? loadCredentials({ ...(values['key-file'] ? { keyFile: values['key-file'] } : {}), ...(values['identity-file'] ? { identityFile: values['identity-file'] } : {}) }).identityId : process.env.DASH_IDENTITY_ID) ?? fail('key list needs --identity <id>');
    print(await listKeys(network, identityId));
    return 0;
  }
  if (sub === 'revoke') {
    const identityFile = values['identity-file'] ?? fail('key revoke needs --identity-file (with the MASTER key)');
    const keyId = Number(values['key-id'] ?? fail('key revoke needs --key-id <n>'));
    if (!values.yes && process.stdin.isTTY && !(await confirm(`Disable key ${keyId} on ${network}? [y/N] `))) throw new DeployError('cancelled', 'cancelled');
    await revokeKey({ identityFile, network, keyId });
    print({ disabled: keyId });
    return 0;
  }
  throw new ConfigError('usage: key create | key list | key revoke');
}

function fail(message: string): never {
  throw new ConfigError(message);
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    const known = error instanceof ConfigError || error instanceof CredentialError || error instanceof DeployError || error instanceof SiteError;
    console.error(`dash-platform-deploy: ${known ? (error as Error).message : `unexpected error: ${(error as Error)?.message ?? error}`}`);
    process.exit(known ? 1 : 70);
  },
);
