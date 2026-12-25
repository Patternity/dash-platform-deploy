# setup-identity

A one-time setup on your own computer that gets an identity ready for
`dash-platform-deploy`. It is built on pshenmic's Dash SDKs
([dash-core-sdk](https://github.com/pshenmic/dash-core-sdk),
[dash-platform-sdk](https://github.com/pshenmic/dash-platform-sdk),
[pshenmic-dpp](https://github.com/owl352/pshenmic-dpp)) and the
[Dashscan](https://dashscan.pshenmic.dev) API. It works like this:

1. It asks for a recovery phrase. Nothing you type is shown, and the phrase is never written or sent anywhere.
2. It shows an address of that phrase and waits until you send the deposit.
3. It locks the deposit into a new identity that uses the key set of Dash wallets (DIP-13), so a wallet restored from the same phrase can use the identity too.
4. It registers DPNS names. A contested name, 3-19 characters of letters, `0`, `1` and `-`, enters the masternode vote.
5. It adds a deploy key that can only write to the Dash Sites contract and has its own budget and expiry.
6. It writes the deploy key to a file readable only by you and, if you ask, stores the GitHub secrets with `gh`.

Every step is checked before it is taken, so running the same command again
continues an interrupted run and never pays twice. The state file holds
progress only: the deposit address, the funding transaction and the identity.

## Run

```sh
cd tools/setup-identity
npm ci
node setup-identity.mjs --network mainnet --names mysite123,mysite \
  --github-repo owner/repo --github-env dash-platform
```

Send the amount it shows (`--amount`, 0.5 DASH by default) to the address it
prints. After that, the script needs no more input from you.

The phrase can be typed or pasted. A list with one word per line, numbering
and commas all work. Letters typed in the Russian keyboard layout are read as
the Latin letters of the same keys. If the phrase is not valid, the script says
why by word position, for example "word 3 is not in the BIP39 English list",
without showing any word, and asks again up to three times.

| Option | Meaning |
|---|---|
| `--network` | `mainnet` or `testnet`, required |
| `--names` | DPNS labels without `.dash`, comma separated, required |
| `--amount` | deposit to wait for, default 0.5 DASH; all of it becomes identity credits |
| `--budget` | spending limit of the deploy key, default 0.5 DASH |
| `--expires-days` | the deploy key stops working after this many days, default 365 |
| `--key-out` | deploy key file, default `deploy-key.<network>.json` |
| `--state` | progress file, default `setup-identity.<network>.json` |
| `--identity-index` | DIP-13 identity index to use; by default the first one without an identity |
| `--passphrase` | also ask for the BIP39 passphrase |
| `--github-repo`, `--github-env` | store `DASH_IDENTITY_ID` and `DASH_DEPLOY_KEY` in that environment |
| `--yes` | skip the confirmation of the plan |

## Costs, measured on testnet (protocol 15, the same as mainnet)

| Step | Cost |
|---|---|
| Funding transaction | about 0.000002 DASH network fee |
| Identity, a normal name, a contested name, deploy key | 0.1035 DASH in total |
| of which the masternode vote of a contested name | 0.1 DASH |
| First publish of a small site with the new key | 0.0097 DASH |

## Safety

- The master key and the phrase are used only on your computer. GitHub gets
  only the deploy key, which Platform limits to the Dash Sites contract, the
  budget and the expiry.
- The deploy key is derived from the phrase (DIP-13 key index 6 or later), so a
  lost key file can be written again by running the script once more.
- Each coin is checked against its raw transaction from a Dash node before it
  is spent, because Dash signatures do not cover input values.
- The funding transaction is saved before it is broadcast. If the network
  refuses it, nothing is spent and the next run builds a new one.
- When piped, the phrase is read from standard input, which is meant for
  tests. Typing it in a terminal keeps it out of shell history.
