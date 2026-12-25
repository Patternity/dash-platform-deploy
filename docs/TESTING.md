# Testing

## Unit and mock tests

```sh
npm test
```

They run the publishing logic against the in-memory Platform of dash-sites, with a fee model:

- first publish, estimate, read back verified; unchanged content detected;
- the next release uploads only changed chunks and reuses the rest;
- the budget guard stops before the limit, the previous release stays live, a later run finishes;
- verification notices a file that differs from the folder and one that was not published;
- a name owned by another identity is refused;
- a paid deploy in an untrusted context is refused, its dry run allowed;
- mainnet needs a spending limit; a paid deploy needs a terminal or `--yes`; "no" cancels;
- secret scan: WIF keys of three networks, PEM keys, tokens, forbidden files; ordinary files pass;
- settings: amounts, globs, elsewhere expansion, invalid values.

Before a release, `npm run check:bundle` confirms the bundles hold no valid private key (the SDK
contains base58 strings that only look like keys).

## Testnet checks (spend testnet credits)

Run with a testnet identity in `.secrets/` (git-ignored, mode 600). Recorded on 2026-12-26:

| Check | Result |
| --- | --- |
| Identity from a 3 tDASH asset lock | created, 2.99876 DASH credits |
| Register `dashabc-test-2612` | 0.00063 DASH |
| First publish of the minimal site | 0.00807 DASH (estimate 0.00772), 27 s |
| Every file fetched and compared | 8 of 8 identical |
| Browser through the testnet gateway | navigation, JSON, PDF, SVG, PNG work |
| Identical republish (dash-sites CLI) | 0 chunks, still 0.00005 DASH for the record: why this tool sends nothing instead |
| One file changed | 2 chunks, 0.00156 DASH, 12 s |
| Deploy key bound to Dash Sites, 0.05 DASH, 30 days | publishes; budget falls by the fee |
| That key registering a DPNS name, bypassing client checks | refused by Platform |
| Key with 0.002 DASH budget, deploy needing 0.0099 | refused by Platform before any chunk; site unchanged; finished with another key |
| `key create`, `key list`, `key revoke` of this tool | work |
| This tool: unchanged deploy | nothing sent |
| This tool: limit below estimate | refused, nothing sent |
| This tool: deploy with the bound key | 0.00421 DASH (estimate 0.00493), verified |
| This tool: a WIF in a JS file, an identity file in the folder | refused |
| DashABC to `dashabc-2612` | 0.160 DASH (estimate 0.171), 1 min 46 s, verified, works in a browser |
