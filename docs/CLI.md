# CLI reference

```
dash-platform-deploy <command> [folder] [options]
```

The result of a command is printed to stdout as JSON; progress and warnings go to stderr. Keys are
never printed.

## Commands

| Command | What it does | Pays |
| --- | --- | --- |
| `init` | writes `dash-platform-deploy.json` with `--name`, `--network`, `--dir`, `--build-command` | no |
| `validate [folder]` | offline: refuses secrets, checks limits, links and `download` links | no |
| `estimate [folder]` | reads what the name stores now and estimates what a deploy would add | no |
| `deploy [folder]` | publishes after a confirmation (or `--yes`), then verifies | yes |
| `status` | what the name points at now: content URI, revision, time | no |
| `verify [folder]` | reads the site back with proofs and checks every file; with a folder, compares too | no |
| `key create` | adds a deploy key (needs the MASTER key) | yes, small fee |
| `key list` | keys of an identity with bounds, budgets left and expiries | no |
| `key revoke` | disables a key (needs the MASTER key) | yes, small fee |

## Options

| Option | Meaning |
| --- | --- |
| `--name <label>` | DPNS label, `alice` or `alice.dash` |
| `--network testnet\|mainnet` | default testnet |
| `--config <file>` | settings file, default `./dash-platform-deploy.json` |
| `--dir <folder>` | folder, if not given as an argument |
| `--build` | run the `build` command from the settings before `deploy` |
| `--max-cost <DASH>` | refuse a deploy estimated above this and stop one that would pass it; required on mainnet |
| `--dry-run` | everything except paying |
| `--force` | publish even when the name already shows exactly this content |
| `--prune` | after publishing, delete chunks of releases before the one replaced |
| `--yes`, `-y` | no confirmation prompt (CI); without a terminal a paid command needs it |
| `--key-file <file>` | deploy key file from `key create` |
| `--identity-file <file>` | identity file with keys; its HIGH key signs |
| `--identity <id>` | identity for `key list` |
| `--budget <DASH>`, `--expires <days>`, `--out <file>` | for `key create` |
| `--key-id <n>` | for `key revoke` |

Environment: `DASH_IDENTITY_ID` and `DASH_PRIVATE_KEY` (WIF) instead of a key file.

Key and identity files must not be readable by other users (`chmod 600`). A key of the other
network is refused before connecting.

## Settings file

`dash-platform-deploy.json` ([schema](../schema/config.schema.json)). Unknown keys are refused.

```json
{
  "name": "dashabc",
  "network": "mainnet",
  "directory": "dist",
  "build": "DASH_PLATFORM=1 node scripts/build.mjs --html-only",
  "exclude": ["/assets/og/*", "/downloads/*.pdf"],
  "elsewhere": [
    { "match": "/downloads/dashabc-en.pdf", "places": ["https://dashabc.page{path}"] }
  ],
  "maxCost": "0.3"
}
```

- `exclude`: site paths not to publish. `*` matches within a path segment, `**` across segments.
- `elsewhere`: files kept outside Platform. Platform stores only their size and SHA-256; browsers
  fetch them from the first place that serves exactly those bytes. A glob matches files of the
  folder; an exact path is kept elsewhere even if the folder lacks it, and its bytes are then taken
  from the first place. `{path}` in a place is replaced by the site path. Before publishing, every
  place is asked for the file and the deploy stops if one does not serve it.
- Command-line options override the file.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done (including "unchanged") |
| 1 | refused or failed with a known reason; nothing unsafe happened |
| 2 | `validate` found files that must not be published |
| 3 | published, but verification found a difference |
| 70 | unexpected error |

## What `deploy` does, in order

1. Reads the folder, refuses secrets, applies `exclude` and `elsewhere`, builds the manifest.
2. Reads the name and what it stores, with proofs. Stops if the name is not registered.
3. Unchanged content: stops, sends nothing (unless `--force`).
4. Checks `--max-cost` against the estimate; refuses a paid deploy in an untrusted context.
5. Asks for confirmation, unless `--yes`.
6. Loads the key, checks its network, the name's owner, the key's expiry, the balance and the key's
   remaining budget.
7. Uploads missing chunks, stopping before the limit would be passed, then switches the record.
8. Reads the site back as a browser does and compares every file with the folder.
