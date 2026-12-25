# Security

Everything published is public and permanent: a new release replaces what the name shows, but the
old chunks stay readable until deleted, and copies may exist. Publish only what may be public.

## What the tool refuses

Before any network request, `validate` and `deploy` refuse a folder containing:

- environment and secret files: `.env*`, `.dev.vars`, `.npmrc`, `.netrc`, `credentials*.json`;
- keys and keystores: `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.kdbx`, SSH keys, `*.wif`, `wallet.dat`;
- Dash identity, deploy key and funding files;
- anything under `.git/`, `.ssh/`, `.aws/`, `.secrets/`, `.wrangler/`, `node_modules/`;
- text files containing a PEM private key, a GitHub, AWS, Slack or API token, or a WIF private key
  (checked by decoding, so ordinary base58 text passes).

Hidden files are not published at all (except `.well-known/`) and are listed in the report.

## Identity and keys

A Dash Platform identity has several keys. Which one signs a deploy matters:

| Key | Can do | Use for deploys |
| --- | --- | --- |
| MASTER | add and disable keys | never; only for `key create` and `key revoke`, on your machine |
| CRITICAL / HIGH authentication | write documents of any contract, including registering and transferring DPNS names | a first local test on testnet at most |
| TRANSFER | move credits | never |
| **Deploy key** (`key create`) | write Dash Sites documents only, up to its budget, until its expiry | yes |

A deploy key is an AUTHENTICATION/HIGH key with three limits that **Platform** enforces, not the
tool, all measured on testnet:

- **Contract bounds:** a name registration signed with it was refused with "Batch member is outside
  the contract bounds of key 4".
- **Total budget:** a chunk that would pass it was refused ("public key 5 has 200000000 credits of
  budget left, the state transition requires 437184000"); the site kept its previous release.
- **Expiry:** after it, the key cannot sign.

What a deploy key cannot limit: which name of the identity it publishes under, and the content. A
leaked deploy key can publish anything under any of the identity's names until it is revoked or
runs out of budget. Keep separate identities for unrelated projects, keep budgets small, and revoke
with `key revoke`.

## Handling secrets

- Keys come from files (mode 600 enforced) or the `DASH_IDENTITY_ID` / `DASH_PRIVATE_KEY`
  environment variables. There is no fallback that creates a key or an identity.
- Keys are never printed, logged or written into results or job summaries. The action masks the
  key input.
- A key of the wrong network is refused before connecting.
- `key create` writes the new key file (mode 600, never overwriting) before registering the key, so
  a key is never registered without its private half saved.

## Paying

- Interactive runs ask before paying; non-interactive runs need `--yes`.
- `--max-cost` refuses a deploy estimated above it and stops one that would pass it. Mainnet
  refuses to deploy without it.
- Unchanged content sends nothing.
- The balance and the deploy key's remaining budget are checked against the estimate first.

## CI

See [GitHub Action](GITHUB_ACTION.md#safety): no paid runs for pull requests, environments with
protected branches, deploy keys only, one deploy at a time, pinned actions.

## Trust

The tool trusts the Dash SDK's proof verification for reads (the SDK checks Platform proofs against
quorum keys it fetches from Dash's quorum service in trusted mode). Visitors' browsers on dash.site
verify the chain themselves. The bundled dash-sites library is pinned to a commit
(`vendor/dash-sites/PROVENANCE.md`); review a newer copy before updating.
