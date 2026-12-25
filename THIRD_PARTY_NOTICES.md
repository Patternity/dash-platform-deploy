# Third-party notices

dash-platform-deploy builds on the following open-source software. Their license texts
are kept with the code and inside the bundles in `dist/`.

| Component | License | Where |
| --- | --- | --- |
| dash-sites (protocol library and CLI helpers), Copyright (c) 2026 PastaPastaPasta | MIT | `vendor/dash-sites/` (unmodified copy, see `PROVENANCE.md` and `LICENSE` there) |
| @dashevo/evo-sdk, @dashevo/wasm-sdk (Dash SDK), Copyright (c) Dash Core Group, Inc. | MIT | npm dependency, bundled into `dist/` |
| @dashevo/x11-hash-js | MIT | npm dependency, bundled |
| @noble/hashes, @noble/secp256k1, @scure/base, Copyright (c) Paul Miller | MIT | npm dependencies, bundled |
| fflate | MIT | npm dependency, bundled |
| brotli (decoder) | MIT | npm dependency, bundled |

The Dash Sites protocol (data contract, manifest format) is the one dash.site reads, so sites
published with this tool open there and in the Dash Sites browser extension.
