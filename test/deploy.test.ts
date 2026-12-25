// Publishing logic against the in-memory Platform of dash-sites. No network.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSite, type FeeModel, type PlatformWriter } from '@dash-sites/core';
import { MemoryPlatform } from '@dash-sites/core/memory';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { budgetGuard, estimateDeploy, publish, verifySite } from '../src/deploy.js';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const fees: FeeModel = { chunk: (bytes) => BigInt(bytes) * 30_000n + 36_000_000n, siteRecord: () => 60_000_000n };

/** A memory writer whose balance falls by the fee of every chunk and record it writes, as on Platform. */
function paying(platform: MemoryPlatform, identity: string): PlatformWriter {
  const writer = platform.as(identity);
  return new Proxy(writer, {
    get(target, prop, receiver) {
      if (prop === 'createChunk') return async (siteId: string, hash: string, data: Uint8Array) => { await target.createChunk(siteId, hash, data); platform.funds -= fees.chunk(data.length); };
      if (prop === 'putSite') return async (...args: Parameters<PlatformWriter['putSite']>) => { const r = await target.putSite(...args); platform.funds -= fees.siteRecord(0); return r; };
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

vi.mock('@dash-sites/core/evo', async (importOriginal) => ({ ...(await importOriginal<object>()), loadFeeModel: async () => fees }));

// Incompressible, so it fills chunks of its own that later releases can reuse
const photo = crypto.getRandomValues(new Uint8Array(40_000));

const site = (version: number) => [
  { path: '/index.html', bytes: text(`<!doctype html><a href="about/">about</a> v${version}`) },
  { path: '/about/index.html', bytes: text('<!doctype html><a href="../">back</a>') },
  { path: '/photo.bin', bytes: photo },
];

describe('publishing', () => {
  let platform: MemoryPlatform;
  beforeEach(() => {
    platform = new MemoryPlatform();
    platform.registerName('alice', 'owner');
  });

  it('estimates a first publish, publishes it and reads it back verified', async () => {
    const bundle = buildSite(site(1));
    const writer = paying(platform, 'owner');
    const before = await estimateDeploy(writer, 'testnet', 'alice', bundle);
    expect(before).toMatchObject({ registered: true, ownerId: 'owner', unchanged: false, reused: 0 });
    expect(before.missing.length).toBe(bundle.stats.chunks);

    const result = await publish(writer, 'alice', bundle, { fees });
    expect(result).toMatchObject({ revision: 2, uploaded: bundle.stats.chunks, reused: 0 });
    expect(result.spentCredits).toBeGreaterThan(0n);

    const local = new Map(site(1).map((f) => [f.path, f.bytes]));
    expect(await verifySite(writer, 'alice', { expectContent: bundle.contentUri, local })).toMatchObject({ ok: true, files: 3 });
    expect((await estimateDeploy(writer, 'testnet', 'alice', bundle)).unchanged).toBe(true);
  });

  it('uploads only what changed on the next release', async () => {
    const writer = paying(platform, 'owner');
    await publish(writer, 'alice', buildSite(site(1)), { fees });
    const next = buildSite(site(2));
    const estimate = await estimateDeploy(writer, 'testnet', 'alice', next);
    expect(estimate.reused).toBeGreaterThan(0);
    const result = await publish(writer, 'alice', next, { fees });
    expect(result.uploaded).toBe(estimate.missing.length);
    expect(result.reused).toBe(estimate.reused);
  });

  it('stops before the budget is exceeded and leaves the previous release live', async () => {
    const writer = paying(platform, 'owner');
    const first = buildSite(site(1));
    await publish(writer, 'alice', first, { fees });
    const next = buildSite(site(2));
    await expect(publish(writer, 'alice', next, { fees, maxCredits: 1_000_000n })).rejects.toThrow(/budget/);
    expect((await verifySite(writer, 'alice')).content).toBe(first.contentUri);
    // Running again with enough budget finishes the release
    const done = await publish(writer, 'alice', next, { fees, maxCredits: 10n ** 11n });
    expect(done.content).toBe(next.contentUri);
  });

  it('notices a published file that differs from the local folder', async () => {
    const writer = paying(platform, 'owner');
    const bundle = buildSite(site(1));
    await publish(writer, 'alice', bundle, { fees });
    const local = new Map(site(1).map((f) => [f.path, f.bytes]));
    local.set('/index.html', text('changed locally'));
    local.set('/new.html', text('not published'));
    const report = await verifySite(writer, 'alice', { local });
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/index.html: differs[\s\S]*new.html: in the folder but not published/);
  });

  it('refuses to publish a name the identity does not own', async () => {
    platform.registerName('bob', 'someone-else');
    await expect(publish(paying(platform, 'owner'), 'bob', buildSite(site(1)), { fees })).rejects.toThrow(/owned by/);
  });

  it('guards only chunk writes', async () => {
    const writer = paying(platform, 'owner');
    const guarded = budgetGuard(writer, 0n, await writer.balance(), () => 1n);
    expect(await guarded.balance()).toBe(platform.funds);
    await expect(guarded.createChunk('x', 'y', new Uint8Array(1))).rejects.toThrow(/budget/);
  });
});

describe('deploy command safety', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpd-'));
  mkdirSync(join(dir, 'about'));
  for (const f of site(1)) writeFileSync(join(dir, f.path), f.bytes);

  it('refuses a paid deploy in an untrusted context but allows its dry run', async () => {
    const platform = new MemoryPlatform();
    platform.registerName('alice', 'owner');
    vi.doMock('../src/platform.js', async (importOriginal) => ({ ...(await importOriginal<object>()), connectReader: async () => platform.as('owner') }));
    vi.resetModules();
    const commands = await import('../src/commands.js');
    const ctx = { config: {}, network: 'testnet' as const, directory: dir, name: 'alice', log: () => {} };
    await expect(commands.deploy(ctx, { yes: true, dryRun: false, force: false, untrusted: 'the pull_request event' })).rejects.toThrow(/untrusted/);
    expect((await commands.deploy(ctx, { yes: true, dryRun: true, force: false, untrusted: 'the pull_request event' })).status).toBe('dry-run');
  });

  it('answers a dry run for a name that is not registered yet, and refuses to pay for it', async () => {
    const platform = new MemoryPlatform();
    vi.doMock('../src/platform.js', async (importOriginal) => ({ ...(await importOriginal<object>()), connectReader: async () => platform.as('owner') }));
    vi.resetModules();
    const commands = await import('../src/commands.js');
    const ctx = { config: {}, network: 'testnet' as const, directory: dir, name: 'nobody', log: () => {} };
    const dry = await commands.deploy(ctx, { yes: true, dryRun: true, force: false });
    expect(dry.status).toBe('dry-run');
    expect(dry.problems?.[0]).toMatch(/not registered/);
    await expect(commands.deploy(ctx, { yes: true, dryRun: false, force: false })).rejects.toThrow(/not registered/);
  });

  it('needs a spending limit on mainnet and a terminal or --yes to pay', async () => {
    const platform = new MemoryPlatform();
    platform.registerName('alice', 'owner');
    vi.doMock('../src/platform.js', async (importOriginal) => ({ ...(await importOriginal<object>()), connectReader: async () => platform.as('owner') }));
    vi.resetModules();
    const commands = await import('../src/commands.js');
    const base = { config: {}, directory: dir, name: 'alice', log: () => {} };
    await expect(commands.deploy({ ...base, network: 'mainnet' }, { yes: true, dryRun: false, force: false })).rejects.toThrow(/spending limit/);
    await expect(commands.deploy({ ...base, network: 'testnet' }, { yes: false, dryRun: false, force: false })).rejects.toThrow(/--yes/);
    await expect(commands.deploy({ ...base, network: 'testnet' }, { yes: false, dryRun: false, force: false, confirm: async () => false })).rejects.toThrow(/cancelled/);
  });
});
