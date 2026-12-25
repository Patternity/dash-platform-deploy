# Architecture

```
folder ──► dash-platform-deploy ──────────────────────────────► Dash Platform
           │ scan (secrets)                                     │ dash-sites contract
           │ exclude / elsewhere                                │   site record per (name, owner)
           │ dash-sites library: manifest, chunks, publish ─────┤   chunk documents (≤ 14,700 B)
           │ estimate (proved reads of what is stored)          │ DPNS: the name and its owner
           │ budget guard, confirmation                         │
           └ verify (read back with proofs, hash every file) ◄──┘
                                                                ▲
visitor ──► https://<name>.dash.site/ (static page + service worker) ──┘ reads and verifies in the browser
```

## Layers

- `vendor/dash-sites/` — the protocol: manifest format, packing files into chunks, publishing,
  resolving names, reading files with hash checks, files kept elsewhere. An unmodified, pinned copy
  of dash-sites, so sites are exactly what dash.site and the Dash Sites extension read.
- `src/scan.ts` — refuses secrets and local files.
- `src/site.ts` — folder to bundle: exclude, elsewhere, limits, link warnings.
- `src/deploy.ts` — estimate from proved reads, budget guard, publish, verify.
- `src/keys.ts` — deploy keys with contract bounds, budget and expiry.
- `src/commands.ts` — the use cases, shared by `src/cli.ts` (terminal) and `src/action.ts` (GitHub).

## How a release goes live

1. The site record is created empty on the first publish (chunks are stored under it).
2. Chunks the record does not already hold are uploaded, each a document Platform checks for the
   writer being the record's owner.
3. The record's `content` is switched to the new manifest's URI in one transition.

So a deploy is atomic for visitors: they see the old release until step 3 and the new one after.
An interrupted deploy leaves orphan chunks that the next run reuses. Identical content has the same
URI, and the tool then sends nothing.

## Two channels from one source (DashABC)

GitHub Pages and Dash Platform are published from the same repository and commit by separate
workflows. Neither depends on the other at deploy time, except that files kept elsewhere must be
served by their place when a deploy checks them. See [DashABC](DASHABC.md).
