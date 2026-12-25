// Refuses to publish what should never leave the machine: environment files, private keys,
// wallet files, Git metadata and text that contains key material. Everything published to
// Dash Platform is public and cannot be taken back, so a finding stops the deploy.

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';

export interface Finding {
  path: string;
  reason: string;
}

const base58check = createBase58check(sha256);

/** File names that hold secrets or local state and never belong on a website */
const FORBIDDEN_NAMES: Array<[RegExp, string]> = [
  [/^\.env(\..*)?$/i, 'environment file'],
  [/^\.dev\.vars$/i, 'Wrangler secrets file'],
  [/^\.npmrc$|^\.pypirc$|^\.netrc$/i, 'credentials file'],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx|gpg|asc)$/i, 'key or keystore file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH key'],
  [/\.wif$/i, 'private key (WIF)'],
  [/^wallet\.dat$/i, 'wallet file'],
  [/^(identity|deploy-key|funding)(\.[\w-]+)?\.json$/i, 'Dash identity or key file'],
  [/^(credentials|secrets?|service-account)(\.[\w-]+)?\.json$/i, 'credentials file'],
];

/** Directory names whose content is local state */
const FORBIDDEN_DIRS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.secrets', '.wrangler', 'node_modules']);

const TEXT_TYPES = /\.(html?|css|js|mjs|cjs|json|txt|md|xml|svg|map|csv|ya?ml|toml|ini|conf|webmanifest)$/i;
const MAX_TEXT_SCAN = 4 * 1024 * 1024;

const CONTENT_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN ((RSA|EC|DSA|OPENSSH|ENCRYPTED) )?PRIVATE KEY-----/, 'PEM private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bsk-(live|proj|ant)-[A-Za-z0-9_-]{20,}\b/, 'API secret key'],
];

// Dash and Bitcoin WIF version bytes: testnet 239, Dash mainnet 204, Bitcoin mainnet 128
const WIF_VERSIONS = new Set([0xef, 0xcc, 0x80]);
const WIF_CANDIDATE = /\b[1-9A-HJ-NP-Za-km-z]{51,52}\b/g;

/** True when the string decodes as a private key in WIF, not just any base58 text */
export function isWif(candidate: string): boolean {
  try {
    const bytes = base58check.decode(candidate);
    return WIF_VERSIONS.has(bytes[0] as number) && (bytes.length === 33 || (bytes.length === 34 && bytes[33] === 0x01));
  } catch {
    return false;
  }
}

export function scanName(path: string): Finding | undefined {
  const segments = path.split('/').filter(Boolean);
  for (const segment of segments.slice(0, -1)) {
    if (FORBIDDEN_DIRS.has(segment)) return { path, reason: `inside ${segment}/` };
  }
  const name = segments.at(-1) ?? '';
  for (const [re, reason] of FORBIDDEN_NAMES) if (re.test(name)) return { path, reason };
  return undefined;
}

export function scanContent(path: string, bytes: Uint8Array): Finding | undefined {
  if (!TEXT_TYPES.test(path) || bytes.length > MAX_TEXT_SCAN) return undefined;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  for (const [re, reason] of CONTENT_PATTERNS) if (re.test(text)) return { path, reason: `contains a ${reason}` };
  for (const match of text.matchAll(WIF_CANDIDATE)) {
    if (isWif(match[0])) return { path, reason: 'contains a private key (WIF)' };
  }
  return undefined;
}

/** Checks the files about to be published. */
export function scanFiles(files: Array<{ path: string; bytes: Uint8Array }>): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const finding = scanName(file.path) ?? scanContent(file.path, file.bytes);
    if (finding) findings.push(finding);
  }
  return findings;
}

/** Hidden files and folders the reader skips, reported so nobody is surprised that they are missing. */
export async function skippedEntries(root: string): Promise<string[]> {
  const skipped: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = `${prefix}/${entry.name}`;
      if ((entry.name.startsWith('.') && entry.name !== '.well-known') || entry.name === 'node_modules') {
        skipped.push(entry.isDirectory() ? `${path}/` : path);
        continue;
      }
      if (entry.isDirectory()) await walk(join(dir, entry.name), path);
    }
  };
  await walk(root, '');
  return skipped;
}
