// GitHub Action entry. Same commands as the CLI; inputs come from INPUT_* variables, results go
// to step outputs and the job summary. A pull request can only run a dry run, never a paid deploy.

import { appendFileSync } from 'node:fs';
import { ConfigError, loadProjectConfig, type Network } from './config.js';
import * as commands from './commands.js';
import { DeployError } from './deploy.js';
import { CredentialError } from './platform.js';
import { SiteError } from './site.js';

const input = (name: string, fallback = ''): string => (process.env[`INPUT_${name.toUpperCase()}`] ?? fallback).trim();
const flag = (name: string, fallback = false): boolean => {
  const value = input(name, fallback ? 'true' : 'false').toLowerCase();
  if (value !== 'true' && value !== 'false') throw new ConfigError(`input ${name} must be true or false`);
  return value === 'true';
};

function setOutput(name: string, value: string): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value.replace(/[\r\n]/g, ' ')}\n`);
}

function summary(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

/** Events whose code may come from outside the repository: no paid operation runs there. */
function untrustedContext(): string | undefined {
  const event = process.env.GITHUB_EVENT_NAME ?? '';
  if (event === 'pull_request' || event === 'pull_request_target' || event === 'pull_request_review' || event === 'pull_request_review_comment' || event === 'issue_comment') return `the ${event} event`;
  return undefined;
}

async function main(): Promise<void> {
  const privateKey = input('private-key');
  if (privateKey) console.log(`::add-mask::${privateKey}`);
  const { config } = loadProjectConfig(input('config') || undefined);
  const network = (input('network') || config.network || 'testnet') as Network;
  if (network !== 'testnet' && network !== 'mainnet') throw new ConfigError('input network must be testnet or mainnet');
  const name = input('name') || config.name;
  const ctx: commands.Context = {
    config,
    network,
    directory: input('directory') || config.directory || 'dist',
    ...(name ? { name } : {}),
    log: (line) => console.log(line),
  };
  if (flag('build')) commands.runBuild(config.build, ctx.log);

  const env = { ...process.env, DASH_IDENTITY_ID: input('identity-id'), DASH_PRIVATE_KEY: privateKey };
  const dryRun = flag('dry-run');
  const untrusted = untrustedContext();
  if (!dryRun && !privateKey) throw new ConfigError('input private-key is empty; in a pull request run with dry-run: true, otherwise pass the deploy key secret');
  process.env.DASH_IDENTITY_ID = env.DASH_IDENTITY_ID;
  process.env.DASH_PRIVATE_KEY = env.DASH_PRIVATE_KEY;

  const result = await commands.deploy(ctx, {
    yes: true,
    dryRun,
    force: flag('force'),
    ...(input('max-cost') ? { maxCost: input('max-cost') } : {}),
    ...(input('prune') ? { prune: flag('prune') } : {}),
    ...(untrusted ? { untrusted } : {}),
  });

  setOutput('status', result.status);
  setOutput('url', result.url);
  setOutput('content', result.content);
  setOutput('spent', result.spent ?? '0');
  if (result.revision !== undefined) setOutput('revision', String(result.revision));

  const rows: Array<[string, string]> = [
    ['Status', result.status],
    ['Name', `${result.name} (${result.network})`],
    ['URL', result.url],
    ['Content', `\`${result.content}\``],
    ['Previous content', result.previousContent ? `\`${result.previousContent}\`` : 'none'],
  ];
  if (result.revision !== undefined) rows.push(['Revision', String(result.revision)]);
  if (result.uploaded !== undefined) rows.push(['Chunks uploaded / reused', `${result.uploaded} / ${result.reused}`]);
  rows.push(['Estimated cost', result.estimatedCost ?? 'unknown']);
  if (result.spent) rows.push(['Spent', result.spent]);
  if (result.remainingKeyBudget) rows.push(['Deploy key budget left', result.remainingKeyBudget]);
  if (result.verified !== undefined) rows.push(['Verified from Platform', result.verified ? 'yes' : 'no']);
  summary(`### Dash Platform deploy\n\n| | |\n| --- | --- |\n${rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')}\n`);
  for (const problem of result.problems ?? []) console.log(result.status === 'dry-run' ? `::warning::${problem}` : `::error::verify: ${problem}`);
  if (result.status === 'published' && result.verified === false) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const known = error instanceof ConfigError || error instanceof CredentialError || error instanceof DeployError || error instanceof SiteError;
  const message = known ? (error as Error).message : `unexpected error: ${(error as Error)?.message ?? error}`;
  console.log(`::error::${message.replace(/\r?\n/g, ' ')}`);
  summary(`### Dash Platform deploy failed\n\n${message}\n`);
  process.exitCode = 1;
});
