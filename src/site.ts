// Turns a folder into a Dash Sites bundle: reads it, refuses secrets, applies the exclude and
// elsewhere settings, and builds the manifest and chunks with the dash-sites protocol library.

import { buildSite, checkLinks, describeLinkProblem, MAX_SITE_BYTES, type SiteBundle, type SiteFile } from '@dash-sites/core';
import { readSiteDirectory } from '../vendor/dash-sites/cli/files.js';
import { cliPlaces, storeElsewhere } from '../vendor/dash-sites/cli/places.js';
import { expandElsewhere, matchesAny, type ProjectConfig } from './config.js';
import { scanFiles, skippedEntries, type Finding } from './scan.js';

/** The gateway process on testnet serves sites up to this size; dash.site and the extension take 50 MB. */
export const GATEWAY_SITE_BYTES = 25 * 1024 * 1024;

export interface PreparedSite {
  files: SiteFile[];
  bundle: SiteBundle;
  findings: Finding[];
  excluded: string[];
  skipped: string[];
  elsewhere: string[];
  warnings: string[];
}

export class SiteError extends Error {}

export async function prepareSite(directory: string, config: ProjectConfig, name: string | undefined, report: (line: string) => void = () => {}): Promise<PreparedSite> {
  const all = await readSiteDirectory(directory);
  const skipped = await skippedEntries(directory);
  const findings = scanFiles(all);
  const excludePatterns = config.exclude ?? [];
  const excluded = all.filter((file) => matchesAny(file.path, excludePatterns)).map((file) => file.path);
  let files = all.filter((file) => !matchesAny(file.path, excludePatterns));

  // Elsewhere rules are matched against the whole folder, so an excluded file can still be listed:
  // it is then taken from its first place, and only its size and hash are stored on Platform.
  const placeMap = expandElsewhere(config.elsewhere ?? [], all.map((file) => file.path));
  if (placeMap.size > 0) {
    const origin = `https://${(name ?? 'site').toLowerCase().replace(/\.dash$/, '')}.dash.site`;
    files = await storeElsewhere(files, placeMap, cliPlaces(origin).fetchers, report);
  }

  let bundle: SiteBundle;
  try {
    bundle = buildSite(files, { spa: config.spa ?? false });
  } catch (error) {
    throw new SiteError(`the folder cannot be published: ${(error as Error).message}`);
  }

  const warnings: string[] = [];
  if (!bundle.manifest.files['/index.html']) warnings.push('the site has no /index.html');
  for (const problem of checkLinks(files, { spa: config.spa ?? false })) warnings.push(describeLinkProblem(problem));
  if (bundle.stats.bytes > MAX_SITE_BYTES) throw new SiteError(`the site is ${bundle.stats.bytes} bytes; readers accept at most ${MAX_SITE_BYTES}`);
  if (bundle.stats.bytes > GATEWAY_SITE_BYTES) warnings.push(`the site is larger than ${GATEWAY_SITE_BYTES} bytes, which the testnet gateway refuses (dash.site and the extension accept it)`);

  return { files, bundle, findings, excluded, skipped, elsewhere: [...placeMap.keys()], warnings };
}
