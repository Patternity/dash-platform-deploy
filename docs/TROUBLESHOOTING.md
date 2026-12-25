# Troubleshooting

| Message | Meaning and fix |
| --- | --- |
| `refusing to publish secrets or local files` | A file looks like a key, an environment file or Git metadata. Remove it from the folder; never publish it. |
| `is not registered on testnet` | The name does not exist on that network. Register it in a wallet, or check `--network`. |
| `belongs to ..., not to the signing identity` | The key belongs to another identity than the name's owner. |
| `the estimated cost ... is above the limit` | Nothing was sent. Raise `--max-cost` after the user agrees, or keep large files elsewhere. |
| `stopped before exceeding the budget` | Some chunks were stored, the name still shows the previous release. Run again with a higher limit; stored chunks are reused. |
| `has ... of its budget left` | The deploy key's Platform budget is too small. Create a new key or raise its budget. |
| `the private key is a mainnet key, but the network is testnet` | The key and the network do not match. |
| `can be read by other users` | Run `chmod 600` on the key or identity file. |
| `not every place serves its file` | A file kept elsewhere is not served with the same bytes at its address. Upload it there first. |
| `verified: false` | The name points at the new content, but a file did not read back as published. Run `verify` again in a minute; a lagging node can answer from an older block. |
| Turnstile or an API fails on the published site | The service must allow the site's origin `https://<label>.dash.site`. |

Any failed deploy can be run again: it never creates a second release and reuses what is stored.
