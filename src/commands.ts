// The commands, shared by the terminal CLI and the GitHub Action. Each returns a plain result
// object; the callers decide how to print it. No secret ever enters a result.

import { execSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatDash, parseName } from '@dash-sites/core';
import { CONFIG_FILE, ConfigError, dashToCredits, type Network, type ProjectConfig } from './config.js';
import { DeployError, estimateDeploy, publish, verifySite, type Estimate } from './deploy.js';
import { connectReader, connectWriter, loadCredentials, siteUrl, type Credentials } from './platform.js';
import { prepareSite, type PreparedSite } from './site.js';

export interface Context {
  config: ProjectConfig;
  network: Network;
  directory: string;
  name?: string;
  log: (line: string) => void;
}

export interface CredentialOptions {
  keyFile?: string;
  identityFile?: string;
}

function requireName(ctx: Context): string {
  const name = ctx.name ?? ctx.config.name;
  if (!name || !parseName(name)) throw new ConfigError('no site name: pass --name or set "name" in dash-platform-deploy.json');
  return name;
}

export function runBuild(command: string | undefined, log: (line: string) => void): void {
  if (!command) throw new ConfigError('no build command: set "build" in dash-platform-deploy.json');
  log(`running the build: ${command}`);
  execSync(command, { stdio: ['ignore', 'inherit', 'inherit'] });
}

function describeSite(site: PreparedSite): Record<string, unknown> {
  return {
    files: site.bundle.stats.files,
    bytes: site.bundle.stats.bytes,
    storedBytes: site.bundle.stats.storedBytes,
    chunks: site.bundle.stats.chunks,
    content: site.bundle.contentUri,
    keptElsewhere: site.elsewhere,
    excluded: site.excluded,
    skippedHidden: site.skipped,
    warnings: site.warnings,
    refused: site.findings,
  };
}

async function loadSite(ctx: Context): Promise<PreparedSite> {
  if (!existsSync(ctx.directory)) throw new ConfigError(`${ctx.directory} does not exist; build the site first or pass the folder`);
  return await prepareSite(ctx.directory, ctx.config, ctx.name ?? ctx.config.name, ctx.log);
}

/** Offline checks: secrets, limits, links. Fails when something would be refused or leak. */
export async function validate(ctx: Context): Promise<{ ok: boolean; site: Record<string, unknown> }> {
  const site = await loadSite(ctx);
  for (const warning of site.warnings) ctx.log(`warning: ${warning}`);
  for (const finding of site.findings) ctx.log(`refused: ${finding.path}: ${finding.reason}`);
  return { ok: site.findings.length === 0, site: describeSite(site) };
}

function describeEstimate(estimate: Estimate): Record<string, unknown> {
  return {
    name: `${estimate.label}.dash`,
    registered: estimate.registered,
    ...(estimate.ownerId ? { owner: estimate.ownerId } : {}),
    currentContent: estimate.currentContent ?? null,
    newContent: estimate.content,
    unchanged: estimate.unchanged,
    chunks: estimate.chunks,
    toUpload: estimate.missing.length,
    reused: estimate.reused,
    estimatedCost: estimate.credits !== undefined ? formatDash(estimate.credits) : 'unknown',
    costIfNothingStored: estimate.fullCredits !== undefined ? formatDash(estimate.fullCredits) : 'unknown',
  };
}

export async function estimate(ctx: Context): Promise<Record<string, unknown>> {
  const site = await loadSite(ctx);
  if (site.findings.length > 0) throw new DeployError(`refusing: ${site.findings.map((f) => `${f.path} (${f.reason})`).join(', ')}`, 'secrets');
  const reader = await connectReader(ctx.network);
  const result = await estimateDeploy(reader, ctx.network, requireName(ctx), site.bundle);
  return { network: ctx.network, ...describeEstimate(result), site: describeSite(site) };
}

export interface DeployOptions extends CredentialOptions {
  yes: boolean;
  dryRun: boolean;
  force: boolean;
  maxCost?: string;
  prune?: boolean;
  /** Asks the user; undefined when there is no terminal */
  confirm?: (question: string) => Promise<boolean>;
  /** Paid operations are refused in an untrusted context, e.g. a pull request */
  untrusted?: string;
}

export interface DeployResult {
  network: Network;
  name: string;
  url: string;
  status: 'published' | 'unchanged' | 'dry-run';
  content: string;
  previousContent: string | null;
  revision?: number;
  uploaded?: number;
  reused?: number;
  spent?: string;
  estimatedCost?: string;
  verified?: boolean;
  identityId?: string;
  keyId?: number;
  remainingKeyBudget?: string;
  problems?: string[];
}

export async function deploy(ctx: Context, options: DeployOptions): Promise<DeployResult> {
  const name = requireName(ctx);
  const site = await loadSite(ctx);
  for (const warning of site.warnings) ctx.log(`warning: ${warning}`);
  if (site.findings.length > 0) throw new DeployError(`refusing to publish secrets or local files: ${site.findings.map((f) => `${f.path} (${f.reason})`).join(', ')}`, 'secrets');
  ctx.log(`${site.bundle.stats.files} files, ${site.bundle.stats.bytes} bytes in ${site.bundle.stats.chunks} chunks${site.elsewhere.length ? `, ${site.elsewhere.length} kept outside Platform` : ''}`);

  const reader = await connectReader(ctx.network);
  const est = await estimateDeploy(reader, ctx.network, name, site.bundle);
  const base = { network: ctx.network, name: `${est.label}.dash`, url: siteUrl(est.label.toLowerCase(), ctx.network), content: est.content, previousContent: est.currentContent ?? null };
  const estimated = est.credits !== undefined ? formatDash(est.credits) : 'unknown';
  if (!est.registered) {
    // A dry run still answers what publishing would cost, which helps decide before buying a name
    if (options.dryRun) {
      ctx.log(`warning: ${est.label}.dash is not registered on ${ctx.network}; register it in a wallet before a real deploy (estimated first publish ${estimated})`);
      return { ...base, status: 'dry-run', estimatedCost: estimated, problems: [`${est.label}.dash is not registered on ${ctx.network}`] };
    }
    throw new DeployError(`${est.label}.dash is not registered on ${ctx.network}; register it in a wallet first`, 'unregistered');
  }
  ctx.log(`${est.label}.dash on ${ctx.network}: ${est.missing.length} chunks to upload, ${est.reused} already stored, estimated cost ${estimated}`);

  if (est.unchanged && !options.force) {
    ctx.log('the name already shows exactly this content; nothing to publish (pass --force to rewrite the record anyway)');
    return { ...base, status: 'unchanged', estimatedCost: formatDash(0n) };
  }
  if (options.dryRun) return { ...base, status: 'dry-run', estimatedCost: estimated };
  if (options.untrusted) throw new DeployError(`refusing a paid deploy from an untrusted context (${options.untrusted}); only --dry-run runs there`, 'untrusted');

  const maxCost = options.maxCost ?? ctx.config.maxCost;
  const maxCredits = maxCost !== undefined ? dashToCredits(maxCost, '--max-cost') : undefined;
  if (ctx.network === 'mainnet' && maxCredits === undefined) throw new ConfigError('mainnet deploys need a spending limit: pass --max-cost or set "maxCost"');
  if (maxCredits !== undefined && est.credits !== undefined && est.credits > maxCredits) {
    throw new DeployError(`the estimated cost ${estimated} is above the limit ${formatDash(maxCredits)}; nothing was sent`, 'budget');
  }
  if (est.credits === undefined && maxCredits !== undefined) throw new DeployError('the fee model could not be loaded, so the spending limit cannot be checked; nothing was sent', 'budget');

  if (!options.yes) {
    if (!options.confirm) throw new ConfigError('no terminal to confirm the payment: pass --yes to publish without a prompt');
    const ok = await options.confirm(`Publish ${est.label}.dash on ${ctx.network} for about ${estimated}? [y/N] `);
    if (!ok) throw new DeployError('cancelled; nothing was sent', 'cancelled');
  }

  const credentials: Credentials = loadCredentials(options);
  const writer = await connectWriter(ctx.network, credentials);
  try {
    if (writer.identityId !== est.ownerId) throw new DeployError(`${est.label}.dash belongs to ${est.ownerId}, not to the signing identity ${writer.identityId}`, 'not-owner');
    const limits = writer.keyLimits;
    if (limits.expiresAt !== undefined && limits.expiresAt <= Date.now() + 5 * 60_000) throw new DeployError('the signing key has expired or expires within 5 minutes; create a new deploy key', 'key-expired');
    const balance = await writer.balance();
    if (est.credits !== undefined && balance < est.credits) throw new DeployError(`the identity holds ${formatDash(balance)}, less than the estimated ${estimated}; top it up first`, 'balance');
    const keyLeft = await writer.remainingBudget().catch(() => undefined);
    if (keyLeft !== undefined && est.credits !== undefined && keyLeft < est.credits) throw new DeployError(`the deploy key has ${formatDash(keyLeft)} of its budget left, less than the estimated ${estimated}; raise its budget or create a new key`, 'key-budget');

    const result = await publish(writer, name, site.bundle, {
      ...(est.fees ? { fees: est.fees } : {}),
      ...(maxCredits !== undefined ? { maxCredits } : {}),
      prune: options.prune ?? ctx.config.prune ?? false,
      onProgress: ctx.log,
    });
    ctx.log(`published: revision ${result.revision}, ${result.uploaded} chunks uploaded, ${result.reused} reused, spent ${formatDash(result.spentCredits)}`);

    const local = new Map(site.files.filter((f) => !f.src).map((f) => [f.path, f.bytes]));
    ctx.log('verifying the published site as a browser would');
    const verified = await verifySite(reader, name, { expectContent: result.content, local, waitMs: 60_000 });
    for (const problem of verified.problems) ctx.log(`verify: ${problem}`);
    const remaining = await writer.remainingBudget().catch(() => undefined);
    return {
      ...base,
      status: 'published',
      revision: result.revision,
      uploaded: result.uploaded,
      reused: result.reused,
      spent: formatDash(result.spentCredits),
      estimatedCost: estimated,
      verified: verified.ok,
      identityId: writer.identityId,
      keyId: limits.keyId,
      ...(remaining !== undefined ? { remainingKeyBudget: formatDash(remaining) } : {}),
      ...(verified.problems.length ? { problems: verified.problems } : {}),
    };
  } finally {
    writer.forget();
  }
}

export async function status(ctx: Context): Promise<Record<string, unknown>> {
  const name = requireName(ctx);
  const reader = await connectReader(ctx.network);
  const parsed = parseName(name)!;
  const record = (await reader.getName(parsed.normalized)).value;
  if (!record) return { network: ctx.network, name: `${parsed.label}.dash`, registered: false };
  const site = record.site;
  return {
    network: ctx.network,
    name: `${record.domain.label}.dash`,
    registered: true,
    owner: record.domain.ownerId,
    url: siteUrl(record.domain.label.toLowerCase(), ctx.network),
    content: site?.content ?? null,
    revision: site?.revision ?? null,
    updatedAt: site ? new Date(site.updatedAt).toISOString() : null,
  };
}

export async function verify(ctx: Context, compareLocal: boolean): Promise<Record<string, unknown>> {
  const name = requireName(ctx);
  const reader = await connectReader(ctx.network);
  let local: Map<string, Uint8Array> | undefined;
  let expectContent: string | undefined;
  if (compareLocal) {
    const site = await loadSite(ctx);
    local = new Map(site.files.filter((f) => !f.src).map((f) => [f.path, f.bytes]));
    expectContent = site.bundle.contentUri;
  }
  const result = await verifySite(reader, name, { ...(expectContent ? { expectContent } : {}), ...(local ? { local } : {}) });
  return { network: ctx.network, name, ...result };
}

export function init(path: string, config: ProjectConfig): string {
  const file = resolve(path, CONFIG_FILE);
  if (existsSync(file)) throw new ConfigError(`${file} exists already`);
  writeFileSync(file, JSON.stringify({ $schema: 'https://raw.githubusercontent.com/Patternity/dash-platform-deploy/master/schema/config.schema.json', ...config }, null, 2) + '\n');
  return file;
}
