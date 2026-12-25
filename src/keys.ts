// Deploy keys: an AUTHENTICATION/HIGH key of the identity that Platform lets sign only for the
// dash-sites contract, spend at most a set number of credits, and stop working on a set date.
// Platform enforces all three. Creating or revoking one needs the identity's MASTER key, so these
// commands run on a trusted machine, never in CI.

import { existsSync, writeFileSync } from 'node:fs';
import { ContractBounds, IdentityPublicKeyInCreation, IdentitySigner, PrivateKey } from '@dashevo/evo-sdk';
import * as secp from '@noble/secp256k1';
import { connectSdk } from '@dash-sites/core/evo';
import { formatDash } from '@dash-sites/core';
import { readFileSync, statSync } from 'node:fs';
import { checkKeyNetwork, CredentialError, platformConfig } from './platform.js';
import type { Network } from './config.js';

interface IdentityFile {
  network?: string;
  identityId: string;
  identityKeys: Array<{ id?: number; purpose: string; securityLevel: string; privateKeyWif: string }>;
}

function readIdentityFile(path: string): IdentityFile {
  const mode = statSync(path).mode & 0o777;
  if (process.platform !== 'win32' && (mode & 0o077) !== 0) throw new CredentialError(`${path} can be read by other users; run: chmod 600 ${path}`);
  const file = JSON.parse(readFileSync(path, 'utf8')) as IdentityFile;
  if (!file.identityId || !Array.isArray(file.identityKeys)) throw new CredentialError(`${path} is not an identity file`);
  return file;
}

function masterKey(file: IdentityFile, network: Network): string {
  const key = file.identityKeys.find((k) => k.purpose.toUpperCase() === 'AUTHENTICATION' && k.securityLevel.toUpperCase() === 'MASTER');
  if (!key) throw new CredentialError('the identity file has no MASTER key, which adding or disabling keys needs');
  checkKeyNetwork(key.privateKeyWif, network);
  return key.privateKeyWif;
}

export interface DeployKeyFile {
  network: Network;
  identityId: string;
  keyId: number;
  privateKeyWif: string;
  contractId: string;
  totalBudgetCredits: string;
  expiresAt: number;
}

export async function createDeployKey(options: { identityFile: string; network: Network; budgetCredits: bigint; expiresAt: number; out: string }): Promise<Omit<DeployKeyFile, 'privateKeyWif'>> {
  if (existsSync(options.out)) throw new CredentialError(`${options.out} exists; move it away first so a key is never overwritten`);
  if (options.budgetCredits <= 0n) throw new CredentialError('the budget must be more than 0');
  if (options.expiresAt <= Date.now()) throw new CredentialError('the expiry must be in the future');
  const file = readIdentityFile(options.identityFile);
  const master = masterKey(file, options.network);
  const config = platformConfig(options.network);
  const sdk = await connectSdk(config);
  const identity = await sdk.identities.fetch(file.identityId);
  if (!identity) throw new CredentialError(`identity ${file.identityId} does not exist on ${options.network}`);
  const keyId = Math.max(...identity.publicKeys.map((k) => k.keyId)) + 1;
  const secret = secp.utils.randomSecretKey();
  const newKey = PrivateKey.fromBytes(secret, config.network);
  const key = new IdentityPublicKeyInCreation({
    keyId,
    purpose: 'authentication',
    securityLevel: 'high',
    keyType: 'ecdsa_secp256k1',
    data: secp.getPublicKey(secret, true),
    contractBounds: ContractBounds.SingleContract(config.contractId),
    totalBudget: options.budgetCredits,
    expiresAt: BigInt(options.expiresAt),
  });
  const signer = new IdentitySigner();
  signer.addKey(PrivateKey.fromWIF(master));
  signer.addKey(newKey);
  // The key file is written first: if the update then fails, the unused file is harmless; the other
  // order could register a key whose private half is lost.
  const record: DeployKeyFile = {
    network: options.network,
    identityId: file.identityId,
    keyId,
    privateKeyWif: newKey.toWIF(),
    contractId: config.contractId,
    totalBudgetCredits: options.budgetCredits.toString(),
    expiresAt: options.expiresAt,
  };
  writeFileSync(options.out, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  secret.fill(0);
  await sdk.identities.update({ identity, addPublicKeys: [key], signer });
  const { privateKeyWif: _omit, ...shown } = record;
  return shown;
}

export interface KeyInfo {
  keyId: number;
  purpose: string;
  securityLevel: string;
  boundTo?: string;
  totalBudget?: string;
  remainingBudget?: string;
  expiresAt?: string;
  disabled: boolean;
}

export async function listKeys(network: Network, identityId: string): Promise<KeyInfo[]> {
  const sdk = await connectSdk(platformConfig(network));
  const identity = await sdk.identities.fetch(identityId);
  if (!identity) throw new CredentialError(`identity ${identityId} does not exist on ${network}`);
  const budgeted = identity.publicKeys.filter((k) => k.totalBudget !== undefined).map((k) => k.keyId);
  const remaining = new Map<number, bigint | undefined>();
  if (budgeted.length > 0) for (const [id, left] of await sdk.identities.keysRemainingBudgets(identityId, budgeted)) remaining.set(Number(id), left ?? undefined);
  return identity.publicKeys.map((k) => {
    const bounds = k.contractBounds?.toJSON() as { id?: string } | undefined;
    const left = remaining.get(k.keyId);
    return {
      keyId: k.keyId,
      purpose: String(k.purpose),
      securityLevel: String(k.securityLevel),
      ...(bounds?.id ? { boundTo: bounds.id } : {}),
      ...(k.totalBudget !== undefined ? { totalBudget: formatDash(k.totalBudget) } : {}),
      ...(left !== undefined ? { remainingBudget: formatDash(left) } : {}),
      ...(k.expiresAt !== undefined ? { expiresAt: new Date(Number(k.expiresAt)).toISOString() } : {}),
      disabled: k.disabledAt !== undefined,
    };
  });
}

export async function revokeKey(options: { identityFile: string; network: Network; keyId: number }): Promise<void> {
  const file = readIdentityFile(options.identityFile);
  const master = masterKey(file, options.network);
  const sdk = await connectSdk(platformConfig(options.network));
  const identity = await sdk.identities.fetch(file.identityId);
  if (!identity) throw new CredentialError(`identity ${file.identityId} does not exist on ${options.network}`);
  const key = identity.publicKeys.find((k) => k.keyId === options.keyId);
  if (!key) throw new CredentialError(`the identity has no key ${options.keyId}`);
  if (String(key.securityLevel) === 'MASTER' || String(key.purpose) === 'TRANSFER') throw new CredentialError('MASTER and TRANSFER keys cannot be disabled');
  const signer = new IdentitySigner();
  signer.addKey(PrivateKey.fromWIF(master));
  await sdk.identities.update({ identity, disablePublicKeys: [options.keyId], signer });
}
