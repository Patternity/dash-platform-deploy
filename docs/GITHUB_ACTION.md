# GitHub Action

```yaml
- uses: Patternity/dash-platform-deploy@v1
  with:
    directory: dist
    name: yourname
    network: testnet
    identity-id: ${{ secrets.DASH_IDENTITY_ID }}
    private-key: ${{ secrets.DASH_DEPLOY_KEY }}
    max-cost: '0.05'
```

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `directory` | settings, then `dist` | folder to publish |
| `name` | settings | DPNS label |
| `network` | settings, then `testnet` | `testnet` or `mainnet` |
| `identity-id` | | identity that owns the name |
| `private-key` | | WIF of a deploy key, from a secret; masked in logs |
| `max-cost` | settings | the most one deploy may spend, in DASH; required on mainnet |
| `dry-run` | `false` | everything except paying |
| `force` | `false` | publish even when nothing changed |
| `prune` | settings | delete chunks of older releases after publishing |
| `build` | `false` | run the settings' `build` command first |
| `config` | `dash-platform-deploy.json` | settings file |

## Outputs

`status` (`published`, `unchanged`, `dry-run`), `url`, `content`, `revision`, `spent`.
The job summary shows them with the estimate, the deploy key's remaining budget and the
verification result.

## Triggers

The [example workflow](../examples/workflows/deploy-dash-platform.yml) publishes on a published
release and by hand (dry run by default). Other patterns:

```yaml
on:
  push:
    tags: ['v*']          # version tags
  push:
    branches: [main]      # after merge, if every merge should go live
```

## Safety

- **No paid deploy from untrusted code.** For `pull_request`, `pull_request_target`, review and
  comment events the action refuses anything but `dry-run: true`. GitHub also withholds secrets
  from pull requests of forks.
- **Environments.** Keep `DASH_DEPLOY_KEY` in an environment limited to protected branches and
  tags, with required reviewers if a person should approve each deploy.
- **Deploy keys.** The key can only write Dash Sites documents, within its budget and until its
  expiry; Platform enforces all three. Create it with `key create` on your machine; the MASTER key
  never goes to CI.
- **Spending limit.** `max-cost` refuses a deploy estimated above it and stops one that would pass
  it; the previous release stays live.
- **Re-runs are free when nothing changed:** unchanged content sends no transaction.
- **One deploy at a time:** set `concurrency` in the workflow; the protocol does not coordinate two
  publishers of one identity.
- **Pinned actions.** Pin this action and `actions/checkout` by commit in production workflows.
