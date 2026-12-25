# Installation

Node.js 22 or newer is needed. The tool is one bundled file (`dist/dash-platform-deploy.mjs`,
about 16 MB, with the Dash SDK as WebAssembly inside), so no dependencies are installed at run time.

- **npx from GitHub, pinned** (recommended):
  `npx --yes github:Patternity/dash-platform-deploy#<commit or tag> <command>`
- **From a clone:** `git clone`, then `node dist/dash-platform-deploy.mjs <command>`.
- **Build it yourself:** `npm ci && npm run build && npm test`.

The GitHub Action uses the same bundle (`dist/action.mjs`) on the `node24` runner.

Pin a revision in CI and in agent instructions, so a deploy always runs the code you reviewed.
