# DashABC: one source, two channels

[DashABC](https://dashabc.page/) (repository `Patternity/dashabc`) is a static guide in 8 languages
with a PDF per language and a testnet faucet page. It is the first site published with this tool.

| | GitHub Pages | Dash Platform |
| --- | --- | --- |
| Address | https://dashabc.page/ | https://dashabc.dash.site/ (mainnet name `dashabc`, contested) |
| Workflow | `pages.yml`, on every push to master | `dash-platform.yml`, on a published release or by hand |
| Build | `node scripts/build.mjs` (pages, PDFs, previews) | `DASH_PLATFORM=1 node scripts/build.mjs --html-only` |
| PDFs | served by Pages | kept elsewhere: size and SHA-256 on Platform, bytes from dashabc.page, checked by the browser |
| Depends on the other | no | only for the PDFs (at deploy time and when a visitor opens one) |

## Settings (`dash-platform-deploy.json` in the repository)

- `exclude`: `/assets/og/*` (link previews; crawlers never see the Platform copy) and
  `/downloads/*.pdf`.
- `elsewhere`: one exact path per language's PDF, placed at `https://dashabc.page{path}`.
- `maxCost`: 0.3 DASH.

## Measured on testnet

Published to `dashabc-2612.dash` on 2026-12-26 with a deploy key: 58 files, 1.36 MB (0.49 MB stored)
in 38 chunks, 8 PDFs kept elsewhere; estimated 0.171 DASH, spent 0.160 DASH, 1 min 46 s, verified.
In a browser through the testnet gateway the start page loaded in 15 s; the Russian page, the
English PDF (1,459,929 bytes, fetched from dashabc.page and checked), the styles and the faucet page
all loaded.

## Findings applied to DashABC

- **`download` links**: Chrome saves them without asking the dash.site verifier. The Platform build
  (`DASH_PLATFORM=1`) drops the attribute, so the PDF opens; Pages keeps it.
- **Languages are light**: about 40 KB per language after compression; a first publish of all 8 is
  about 0.17 DASH, a change to one language about 0.01 DASH.
- **PDFs are heavy and not reproducible**: Chrome writes a new file on every build. Stored on
  Platform they would cost about 4 DASH per release, hence `elsewhere`.

## Dynamic parts

The faucet page is static and calls the faucet API (a Cloudflare Worker). On the Platform copy the
page's origin is `https://dashabc.dash.site`, so the Worker must allow it in `ALLOWED_ORIGINS`, and
the Turnstile widget must list `dashabc.dash.site` among its hostnames. Without that, the page shows
"Could not reach the faucet" (seen on the testnet gateway, whose origin is not allowed). The rest of
the guide has no dynamic parts. GoatCounter counts visits on both hosts.

## Before mainnet

- Register `dashabc` in a wallet: a contested name, so masternodes vote (about two weeks) and a
  contest fee applies.
- Create a mainnet deploy key with a budget for a few releases; add `DASH_IDENTITY_ID` and
  `DASH_DEPLOY_KEY` to the `dash-platform` environment.
- Allow `https://dashabc.dash.site` in the faucet Worker and the Turnstile widget.
- Publish a release, or run the workflow by hand with dry-run first.
