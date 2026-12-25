// Credentials and connections. Keys come from the environment or from 0600 files and are never
// printed, logged or written into reports. A key of the wrong network is refused before connecting.

import { readFileSync, statSync } from 'node:fs';
import { networkConfig, readerConfig, type NetworkConfig } from '@dash-sites/core';
import { connectSdk, EvoReader, EvoWriter } from '@dash-sites/core/evo';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import type { Network } from './config.js';

export interface Credentials {
  identityId: string;
  privateKeyWif: string;
  source: string;
}

const base58check = createBase58check(sha256);
const WIF_VERSION: Record<Network, number> = { testnet: 0xef, mainnet: 0xcc };

export class CredentialError extends Error {}

/** Refuses a key made for the other network, so a testnet key never signs on mainnet and the other way round. */
export function checkKeyNetwork(wif: string, network: Network): void {
  let version: number | undefined;
  try {
    version = base58check.decode(wif.trim())[0];
  } catch {
    throw new CredentialError('the private key is not a valid WIF');
  }
  if (version !== WIF_VERSION[network]) {
    const other = network === 'testnet' ? 'mainnet' : 'testnet';
    throw new CredentialError(version === WIF_VERSION[other] ? `the private key is a ${other} key, but the network is ${network}` : 'the private key is not a Dash key');
  }
}

function readSecretFile(path: string): unknown {
  const mode = statSync(path).mode & 0o777;
  if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
    throw new CredentialError(`${path} can be read by other users (mode ${mode.toString(8)}); run: chmod 600 ${path}`);
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Where the signing key comes from, in order: a deploy key file (written by `key create`), an
 * identity file (as dash-bridge writes it; its HIGH authentication key is used), or the
 * DASH_IDENTITY_ID and DASH_PRIVATE_KEY environment variables. No fallback creates a key.
 */
export function loadCredentials(options: { keyFile?: string; identityFile?: string; env?: NodeJS.ProcessEnv }): Credentials {
  const env = options.env ?? process.env;
  if (options.keyFile) {
    const file = readSecretFile(options.keyFile) as { identityId?: string; privateKeyWif?: string };
    if (!file.identityId || !file.privateKeyWif) throw new CredentialError(`${options.keyFile} has no identityId or privateKeyWif`);
    return { identityId: file.identityId, privateKeyWif: file.privateKeyWif, source: `key file ${options.keyFile}` };
  }
  if (options.identityFile) {
    const file = readSecretFile(options.identityFile) as { identityId?: string; identityKeys?: Array<{ purpose: string; securityLevel: string; privateKeyWif: string }> };
    const key = file.identityKeys?.find((k) => k.purpose.toUpperCase() === 'AUTHENTICATION' && k.securityLevel.toUpperCase() === 'HIGH');
    if (!file.identityId || !key) throw new CredentialError(`${options.identityFile} has no identityId or no AUTHENTICATION/HIGH key`);
    return { identityId: file.identityId, privateKeyWif: key.privateKeyWif, source: `identity file ${options.identityFile}` };
  }
  const identityId = env.DASH_IDENTITY_ID?.trim();
  const privateKeyWif = env.DASH_PRIVATE_KEY?.trim();
  if (identityId && privateKeyWif) return { identityId, privateKeyWif, source: 'DASH_IDENTITY_ID and DASH_PRIVATE_KEY' };
  if (identityId || privateKeyWif) throw new CredentialError('set both DASH_IDENTITY_ID and DASH_PRIVATE_KEY');
  throw new CredentialError('no key: pass --key-file or --identity-file, or set DASH_IDENTITY_ID and DASH_PRIVATE_KEY');
}

export const platformConfig = (network: Network): NetworkConfig => networkConfig(network);

export async function connectReader(network: Network): Promise<EvoReader> {
  return await EvoReader.connect(readerConfig(network));
}

export async function connectWriter(network: Network, credentials: Credentials): Promise<EvoWriter> {
  checkKeyNetwork(credentials.privateKeyWif, network);
  return await EvoWriter.connectAs(networkConfig(network), { identityId: credentials.identityId, privateKeyWif: credentials.privateKeyWif });
}

export { connectSdk };

/** Gateways a published name can be opened on */
export function siteUrl(label: string, network: Network): string {
  return network === 'mainnet' ? `https://${label}.dash.site/` : `https://${label}.id.dashhq.org/`;
}
