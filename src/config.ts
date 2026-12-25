// Project settings: dash-platform-deploy.json, overridden by command-line flags.
// Every value is checked before anything touches the network.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type Network = 'testnet' | 'mainnet';

/** Files matching `match` are kept outside Dash Platform; `{path}` in a place is replaced by the site path. */
export interface ElsewhereRule {
  match: string;
  places: string[];
}

export interface ProjectConfig {
  /** DPNS label the site is published under, e.g. "alice" for alice.dash */
  name?: string;
  network?: Network;
  /** Folder to publish, relative to the config file */
  directory?: string;
  /** Command that builds the folder, run by `deploy --build` */
  build?: string;
  /** Site paths not to publish, as glob patterns ("/assets/og/*") */
  exclude?: string[];
  elsewhere?: ElsewhereRule[];
  /** Serve /index.html for unknown paths (single-page apps) */
  spa?: boolean;
  /** The most one deploy may spend, in DASH */
  maxCost?: string;
  /** After publishing, delete chunks of releases before the one replaced */
  prune?: boolean;
}

export const CONFIG_FILE = 'dash-platform-deploy.json';
export const CREDITS_PER_DASH = 100_000_000_000n;
const KNOWN_KEYS = new Set(['$schema', 'name', 'network', 'directory', 'build', 'exclude', 'elsewhere', 'spa', 'maxCost', 'prune']);

export class ConfigError extends Error {}

/** Reads the config file if there is one; unknown keys are refused so typos do not pass silently. */
export function loadProjectConfig(file?: string): { config: ProjectConfig; path?: string } {
  const path = resolve(file ?? CONFIG_FILE);
  if (!existsSync(path)) {
    if (file) throw new ConfigError(`${file} does not exist`);
    return { config: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ConfigError(`${path} must hold a JSON object`);
  for (const key of Object.keys(raw)) if (!KNOWN_KEYS.has(key)) throw new ConfigError(`${path}: unknown setting "${key}"`);
  return { config: validateConfig(raw as ProjectConfig, path), path };
}

export function validateConfig(config: ProjectConfig, where = 'settings'): ProjectConfig {
  if (config.network !== undefined && config.network !== 'testnet' && config.network !== 'mainnet') {
    throw new ConfigError(`${where}: network must be "testnet" or "mainnet"`);
  }
  if (config.name !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9-]{1,61}[a-zA-Z0-9](\.dash)?$/.test(config.name)) {
    throw new ConfigError(`${where}: name must be a DPNS label such as "alice" or "alice.dash"`);
  }
  for (const pattern of config.exclude ?? []) {
    if (typeof pattern !== 'string' || !pattern.startsWith('/')) throw new ConfigError(`${where}: exclude patterns start with "/", got ${JSON.stringify(pattern)}`);
  }
  for (const rule of config.elsewhere ?? []) {
    if (typeof rule?.match !== 'string' || !rule.match.startsWith('/') || !Array.isArray(rule.places) || rule.places.length === 0) {
      throw new ConfigError(`${where}: each elsewhere rule needs "match" (starting with "/") and a non-empty "places" list`);
    }
    for (const place of rule.places) {
      if (!/^(https:\/\/|ipfs:\/\/)/.test(place)) throw new ConfigError(`${where}: places must be https:// or ipfs:// addresses, got ${place}`);
    }
  }
  if (config.maxCost !== undefined) dashToCredits(config.maxCost, `${where}: maxCost`);
  return config;
}

/** "0.05" DASH to credits, without floating point. */
export function dashToCredits(text: string, what = 'amount'): bigint {
  const match = /^(\d{1,8})(?:\.(\d{1,11}))?$/.exec(String(text).trim());
  if (!match) throw new ConfigError(`${what} must be a DASH amount such as 0.05, got ${JSON.stringify(text)}`);
  return BigInt(match[1] as string) * CREDITS_PER_DASH + BigInt((match[2] ?? '').padEnd(11, '0'));
}

/** Glob to RegExp: `*` matches within one path segment, `**` across segments, `?` one character. */
export function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === '*' && pattern[i + 1] === '*') {
      out += '.*';
      i++;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

export const matchesAny = (path: string, patterns: string[]): boolean => patterns.some((pattern) => globToRegExp(pattern).test(path));

/** Expands elsewhere rules against the files of the folder into the path-to-places map dash-sites takes. */
export function expandElsewhere(rules: ElsewhereRule[], paths: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const rule of rules) {
    // A pattern matches files of the folder; an exact path is kept elsewhere even when the folder
    // does not hold it (it is then taken from its first place), e.g. PDFs a light build skips.
    const exact = !/[*?]/.test(rule.match);
    const re = globToRegExp(rule.match);
    const targets = exact ? [rule.match] : paths.filter((path) => re.test(path));
    for (const path of targets) {
      if (!map.has(path)) map.set(path, rule.places.map((place) => place.replaceAll('{path}', path)));
    }
  }
  return map;
}
