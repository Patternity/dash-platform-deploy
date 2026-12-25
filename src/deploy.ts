// Estimate, publish and verify. The orchestration lives here; the protocol work (chunks,
// manifest, records, proofs) is done by the dash-sites library.

import { estimateCost, formatDash, isCurrent, loadManifest, parseName, publishSite, readElsewhere, readFile, resolveName, siteChunks, type FeeModel, type PlatformReader, type PlatformWriter, type SiteBundle } from '@dash-sites/core';
import { loadFeeModel } from '@dash-sites/core/evo';
import { sha256 } from '@noble/hashes/sha2.js';
import { cliPlaces } from '../vendor/dash-sites/cli/places.js';
import { platformConfig } from './platform.js';
import type { Network } from './config.js';

const QUERY_BATCH = 100;

export interface Estimate {
  label: string;
  registered: boolean;
  ownerId?: string;
  siteId?: string;
  currentContent?: string;
  content: string;
  unchanged: boolean;
  chunks: number;
  missing: string[];
  reused: number;
  /** Upper estimate of this deploy in credits; undefined when the fee model could not be loaded */
  credits?: bigint;
  /** What the site would cost with nothing stored yet */
  fullCredits?: bigint;
  fees?: FeeModel;
}

export class DeployError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** What a deploy of `bundle` under `name` would upload and cost, read from Platform with proofs. */
export async function estimateDeploy(reader: PlatformReader, network: Network, name: string, bundle: SiteBundle): Promise<Estimate> {
  const parsed = parseName(name);
  if (!parsed) throw new DeployError(`${name} is not a valid DPNS name`, 'invalid-name');
  const record = (await reader.getName(parsed.normalized)).value;
  const site = record?.site && isCurrent(record.domain, record.site) ? record.site : undefined;
  const all = [...bundle.chunks.keys()];
  const present = new Set<string>();
  if (site) {
    for (let i = 0; i < all.length; i += QUERY_BATCH) {
      for (const hash of (await reader.getChunks(site.id, all.slice(i, i + QUERY_BATCH))).keys()) present.add(hash);
    }
  }
  const missing = all.filter((hash) => !present.has(hash));
  const fees = await loadFeeModel(platformConfig(network)).catch(() => undefined);
  return {
    label: record?.domain.label ?? parsed.label,
    registered: record !== undefined,
    ...(record ? { ownerId: record.domain.ownerId } : {}),
    ...(site ? { siteId: site.id } : {}),
    ...(site?.content ? { currentContent: site.content } : {}),
    content: bundle.contentUri,
    unchanged: site?.content === bundle.contentUri,
    chunks: all.length,
    missing,
    reused: present.size,
    ...(fees ? { fees, credits: estimateCost(bundle, fees, missing).total, fullCredits: estimateCost(bundle, fees).total } : {}),
  };
}

/**
 * Stops a deploy before a chunk would take the spending past `maxCredits`. The chunks already stored
 * stay; the name keeps pointing at the previous release, and a later run reuses them.
 */
export function budgetGuard(writer: PlatformWriter, maxCredits: bigint, startBalance: bigint, chunkCredits: (bytes: number) => bigint): PlatformWriter {
  return new Proxy(writer, {
    get(target, prop, receiver) {
      if (prop === 'createChunk') {
        return async (siteId: string, hash: string, data: Uint8Array) => {
          const spent = startBalance - (await target.balance());
          const next = chunkCredits(data.length);
          if (spent + next > maxCredits) {
            throw new DeployError(`stopped before exceeding the budget: spent ${formatDash(spent)}, the next chunk costs about ${formatDash(next)}, the limit is ${formatDash(maxCredits)}. The site still shows the previous release; run again with a higher --max-cost to finish`, 'budget');
          }
          return await target.createChunk(siteId, hash, data);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export interface PublishReport {
  content: string;
  revision: number;
  uploaded: number;
  reused: number;
  spentCredits: bigint;
  pruned?: { deleted: number; skipped?: string };
}

export async function publish(writer: PlatformWriter, name: string, bundle: SiteBundle, options: { fees?: FeeModel; maxCredits?: bigint; prune?: boolean; onProgress?: (line: string) => void }): Promise<PublishReport> {
  const start = await writer.balance();
  const guarded = options.maxCredits !== undefined && options.fees ? budgetGuard(writer, options.maxCredits, start, (bytes) => options.fees!.chunk(bytes)) : writer;
  const result = await publishSite(
    guarded,
    name,
    bundle,
    (progress) => {
      if (progress.step === 'upload') options.onProgress?.(`uploaded chunk ${progress.done}/${progress.total}`);
      if (progress.step === 'record') options.onProgress?.('switching the name to the new release');
    },
    { ...(options.fees ? { fees: options.fees } : {}), ...(options.prune ? { prune: {} } : {}) },
  );
  return {
    content: result.site.content ?? '',
    revision: result.site.revision,
    uploaded: result.uploaded,
    reused: result.reused,
    spentCredits: result.creditsSpent,
    ...(result.pruned ? { pruned: { deleted: result.pruned.deleted, ...(result.pruned.skipped ? { skipped: result.pruned.skipped } : {}) } } : {}),
  };
}

export interface VerifyReport {
  ok: boolean;
  content?: string;
  files: number;
  problems: string[];
}

/**
 * Reads the published site back from Platform, the way a visitor's browser does: the record under
 * proof, then every file checked against its SHA-256. With `local`, also compares with the folder.
 */
export async function verifySite(reader: PlatformReader, name: string, options: { expectContent?: string; local?: Map<string, Uint8Array>; waitMs?: number } = {}): Promise<VerifyReport> {
  const deadline = Date.now() + (options.waitMs ?? 0);
  let resolution = await resolveName(reader, name, { preload: true });
  // A node can answer from the block before the write; wait for the new record.
  while (options.expectContent && (resolution.status !== 'ok' || resolution.site.content !== options.expectContent) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    resolution = await resolveName(reader, name, { preload: true });
  }
  if (resolution.status !== 'ok') return { ok: false, files: 0, problems: [`${name} resolves to "${resolution.status}"`] };
  if (resolution.content.scheme !== 'dash-manifest') return { ok: false, content: resolution.site.content, files: 0, problems: [`${name} points at ${resolution.content.scheme} content, not a site stored on Platform`] };
  const problems: string[] = [];
  if (options.expectContent && resolution.site.content !== options.expectContent) problems.push(`the name points at ${resolution.site.content}, not at ${options.expectContent}`);
  const source = siteChunks(reader, resolution);
  const manifest = await loadManifest(resolution.content, source);
  const { fetchers } = cliPlaces(`https://${resolution.canonicalLabel}.dash.site`);
  const paths = Object.keys(manifest.files);
  for (const path of paths) {
    try {
      const { bytes } = await readFile(manifest, path, source, { elsewhere: (p, file) => readElsewhere(p, file, fetchers) });
      const local = options.local?.get(path);
      if (local && toHex(sha256(local)) !== toHex(sha256(bytes))) problems.push(`${path}: differs from the local file`);
    } catch (error) {
      problems.push(`${path}: ${(error as Error).message}`);
    }
  }
  for (const path of options.local?.keys() ?? []) if (!manifest.files[path]) problems.push(`${path}: in the folder but not published`);
  return { ok: problems.length === 0, content: resolution.site.content, files: paths.length, problems };
}
