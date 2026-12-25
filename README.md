# dash-platform-deploy

Publish a static website to **Dash Platform** under your Dash name. A site published as
`alice.dash` opens at `https://alice.dash.site/`, where the visitor's browser reads it from Dash
Platform and checks every file against Platform proofs. There is no web host and no hosting bill:
storage is paid once in Platform credits.

dash-platform-deploy is a command-line tool and a GitHub Action. It uses the
[Dash Sites](https://github.com/PastaPastaPasta/dash-sites) protocol, the one dash.site reads,
and adds what a deploy pipeline needs: secret scanning, cost estimates, spending limits, no payment
for unchanged content, deploy keys limited to publishing, and verification after every deploy.

## Quick start (testnet)

You need Node.js 22 or newer, a Dash identity with Platform credits, and a DPNS name it owns
([Identity and keys](docs/SECURITY.md#identity-and-keys)). If you have none yet,
[tools/setup-identity](tools/setup-identity/README.md) sets everything up in one run from a recovery
phrase and a deposit: identity, names, a deploy key, and the GitHub secrets.

```sh
npx --yes github:Patternity/dash-platform-deploy validate ./dist --name yourname
npx --yes github:Patternity/dash-platform-deploy estimate ./dist --name yourname
npx --yes github:Patternity/dash-platform-deploy deploy ./dist --name yourname --identity-file identity.json
```

`deploy` shows the cost and asks before paying. It prints the address and reports whether the
site read back from Platform matches the folder.

For CI, create a deploy key that can only publish sites, with a budget and an expiry:

```sh
npx --yes github:Patternity/dash-platform-deploy key create \
  --identity-file identity.json --budget 0.5 --expires 90 --out deploy-key.json
```

## GitHub Action

```yaml
- name: Deploy to Dash Platform
  uses: Patternity/dash-platform-deploy@v1
  with:
    directory: dist
    name: yourname
    network: testnet
    identity-id: ${{ secrets.DASH_IDENTITY_ID }}
    private-key: ${{ secrets.DASH_DEPLOY_KEY }}
    max-cost: '0.05'
```

A pull request can only run it with `dry-run: true`. See [GitHub Action](docs/GITHUB_ACTION.md)
and the [example workflow](examples/workflows/deploy-dash-platform.yml).

## Documentation

| | |
| --- | --- |
| [Installation](docs/INSTALL.md) | npx, a pinned revision, or the single-file bundle |
| [CLI reference](docs/CLI.md) | commands, options, settings file, exit codes |
| [GitHub Action](docs/GITHUB_ACTION.md) | inputs, outputs, triggers, safety |
| [EngiScroll](docs/ENGISCROLL.md) | the "Publish Website to Dash Platform" scroll for agents |
| [Security](docs/SECURITY.md) | keys, deploy keys, what Platform enforces, CI |
| [Architecture](docs/ARCHITECTURE.md) | how a site is stored, updated and verified |
| [Known limitations](docs/LIMITATIONS.md) | sizes, names, costs, dynamic features |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | errors and what to do |
| [Example](docs/EXAMPLE.md) | a minimal site published on testnet, with real output |
| [DashABC](docs/DASHABC.md) | a multilingual guide published alongside GitHub Pages |
| [Testing](docs/TESTING.md) | unit tests and the testnet checks |

## License

MIT. The bundled dash-sites protocol library and other components keep their licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
