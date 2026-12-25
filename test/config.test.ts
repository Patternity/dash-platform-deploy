import { describe, expect, it } from 'vitest';
import { ConfigError, dashToCredits, expandElsewhere, globToRegExp, validateConfig } from '../src/config.js';

describe('settings', () => {
  it('converts DASH to credits without floating point', () => {
    expect(dashToCredits('1')).toBe(100_000_000_000n);
    expect(dashToCredits('0.05')).toBe(5_000_000_000n);
    expect(dashToCredits('0.00000000001')).toBe(1n);
    expect(() => dashToCredits('0.1.2')).toThrow(ConfigError);
    expect(() => dashToCredits('-1')).toThrow(ConfigError);
  });

  it('matches globs within and across path segments', () => {
    expect(globToRegExp('/assets/og/*').test('/assets/og/en.png')).toBe(true);
    expect(globToRegExp('/assets/og/*').test('/assets/og/x/en.png')).toBe(false);
    expect(globToRegExp('/downloads/**').test('/downloads/a/b.pdf')).toBe(true);
    expect(globToRegExp('/a.b').test('/aXb')).toBe(false);
  });

  it('expands elsewhere rules into a path-to-places map', () => {
    const map = expandElsewhere([{ match: '/downloads/*.pdf', places: ['https://example.org{path}'] }], ['/index.html', '/downloads/a.pdf', '/downloads/b.pdf']);
    expect([...map.entries()]).toEqual([
      ['/downloads/a.pdf', ['https://example.org/downloads/a.pdf']],
      ['/downloads/b.pdf', ['https://example.org/downloads/b.pdf']],
    ]);
  });

  it('keeps an exact path elsewhere even when the folder does not hold it', () => {
    const map = expandElsewhere([{ match: '/downloads/en.pdf', places: ['https://example.org{path}'] }], ['/index.html']);
    expect(map.get('/downloads/en.pdf')).toEqual(['https://example.org/downloads/en.pdf']);
  });

  it('refuses invalid settings before anything runs', () => {
    expect(() => validateConfig({ network: 'devnet' as never })).toThrow(/network/);
    expect(() => validateConfig({ name: 'a' })).toThrow(/name/);
    expect(() => validateConfig({ exclude: ['assets/*'] })).toThrow(/start with/);
    expect(() => validateConfig({ elsewhere: [{ match: '/x', places: ['http://insecure'] }] })).toThrow(/https/);
    expect(() => validateConfig({ maxCost: 'lots' })).toThrow(/maxCost/);
    expect(validateConfig({ name: 'alice', network: 'mainnet', maxCost: '0.5' })).toBeTruthy();
  });
});
