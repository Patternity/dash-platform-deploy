import { randomBytes } from 'node:crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { isWif, scanFiles } from '../src/scan.js';

const b58c = createBase58check(sha256);
const wif = (version: number): string => b58c.encode(Uint8Array.from([version, ...randomBytes(32), 1]));
const text = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('secret scan', () => {
  it('recognises WIF private keys of Dash testnet, Dash mainnet and Bitcoin', () => {
    for (const version of [0xef, 0xcc, 0x80]) expect(isWif(wif(version))).toBe(true);
    // A Dash address is base58check too, but not a private key
    expect(isWif(b58c.encode(Uint8Array.from([140, ...randomBytes(20)])))).toBe(false);
    expect(isWif('A'.repeat(52))).toBe(false);
  });

  it('refuses secret files and secret content', () => {
    const findings = scanFiles([
      { path: '/.env', bytes: text('X=1') },
      { path: '/keys/server.pem', bytes: text('x') },
      { path: '/identity.testnet.json', bytes: text('{}') },
      { path: '/js/app.js', bytes: text(`const k = "${wif(0xef)}";`) },
      { path: '/notes.txt', bytes: text('-----BEGIN OPENSSH PRIVATE KEY-----') },
      { path: '/ci.yml', bytes: text('token: ghp_' + 'a'.repeat(36)) },
      { path: '/.git/config', bytes: text('x') },
    ]);
    expect(findings.map((f) => f.path)).toEqual(['/.env', '/keys/server.pem', '/identity.testnet.json', '/js/app.js', '/notes.txt', '/ci.yml', '/.git/config']);
  });

  it('lets ordinary site files through', () => {
    const minified = 'var a="' + 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ12'.slice(0, 51) + '";';
    expect(scanFiles([
      { path: '/index.html', bytes: text('<html><body>Hello</body></html>') },
      { path: '/app.js', bytes: text(minified) },
      { path: '/docs/key-concepts.html', bytes: text('private key explained') },
      { path: '/image.png', bytes: randomBytes(1000) },
    ])).toEqual([]);
  });
});
