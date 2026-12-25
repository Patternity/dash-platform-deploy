// Bundles the CLI and the GitHub Action entry into single files under dist/, with the vendored
// dash-sites library and the Dash SDK (WebAssembly) inside, so neither needs npm install to run.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const shared = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'linked',
  alias: { '@dash-sites/core': `${root}vendor/dash-sites/core/src/index.ts` },
  plugins: [{
    name: 'dash-sites-subpaths',
    setup(b) {
      b.onResolve({ filter: /^@dash-sites\/core\/.+/ }, (args) => ({ path: `${root}vendor/dash-sites/core/src/${args.path.split('/').pop()}.ts` }));
    },
  }],
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
};
await build({ ...shared, entryPoints: [`${root}src/cli.ts`], outfile: `${root}dist/dash-platform-deploy.mjs`, banner: { js: `#!/usr/bin/env node\n${shared.banner.js}` } });
await build({ ...shared, entryPoints: [`${root}src/action.ts`], outfile: `${root}dist/action.mjs` });
