# Known limitations

## Protocol and Platform

- **Static sites only.** GET and HEAD; no server code, no form posts, no service worker of the site's
  own. A dynamic feature must call an external API that allows the site's origin
  (`https://<name>.dash.site`) in CORS; a CAPTCHA widget must list that hostname.
- **Size.** Readers accept at most 50 MB and 5,000 files per site, paths of at most 512 bytes; the
  testnet gateway serves at most 25 MB. A file kept elsewhere may be up to 64 MB.
- **Names.** One site per DPNS name and owner. Names of 3 to 19 characters from letters, `0`, `1` and
  `-` are contested and work only after the masternode vote. Every name is `<label>.dash`; there are
  no subdomains.
- **Updates are atomic, deploys are not coordinated.** Two publishers of one identity at the same time
  are not protected against each other by the protocol; run one at a time.
- **Old releases cost storage** until their chunks are deleted (`--prune` or dash-sites `gc`); the
  refund is most of the storage fee, less a processing fee per delete.
- **Readers of older versions** refuse newer manifest formats: files kept elsewhere make a version 3
  manifest, which needs a current dash.site, gateway or extension.

## Browsing

- **Crawlers and link previews** get dash.site's loading page, not the site. Keep a canonical copy on
  an ordinary host where search matters.
- **First visit** loads a verifier of about 6 MB and checks the chain: measured 15 to 19 s on the
  testnet gateway from a sandbox, faster on later visits.
- **`download` links** are saved by Chrome without asking the verifier; remove the attribute.
  `validate` warns.

## The tool

- `estimate` is an upper estimate from Platform's fee model; measured deploys spent 5 to 15 % less.
- `key create` cannot limit a key to one name or one site, only to the Dash Sites contract.
- Wallet sign-in (DashPay App Connect) is not offered; the dash-sites CLI `login` does that.
- `--prune` waits a grace period (25 h by default) before deleting, so browsers serving the previous
  release keep working.

## Costs measured on testnet (December 2026)

| Operation | Cost |
| --- | --- |
| Identity creation | about 0.0012 DASH |
| Non-contested DPNS name | about 0.0006 DASH |
| First publish, 8 files, 17 KB | 0.0081 DASH |
| Same content again | 0 (no transaction) |
| One small file changed | 0.0016 to 0.0042 DASH |
| DashABC, 58 files, 1.36 MB, 0.49 MB stored, 38 chunks | 0.160 DASH |

Storage is about 0.3 DASH per MB after compression.
