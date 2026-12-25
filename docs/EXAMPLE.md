# Example: a minimal site on testnet

[`examples/minimal-site`](../examples/minimal-site) has an HTML start page, a nested page, CSS,
JavaScript that reads a JSON file, an SVG, a PNG and a small PDF, all linked relatively. It was
published to `dashabc-test-2612.dash` on testnet on 2026-12-26.

## Steps and real output

```sh
dash-platform-deploy validate examples/minimal-site --name dashabc-test-2612
# ok: 8 files, 3 chunks, no warnings

dash-platform-deploy key create --identity-file identity.json --budget 0.05 --expires 30 --out deploy-key.json --yes

dash-platform-deploy deploy examples/minimal-site --name dashabc-test-2612 \
  --key-file deploy-key.json --max-cost 0.01 --yes
```

```
dashabc-test-2612.dash on testnet: 2 chunks to upload, 1 already stored, estimated cost 0.00493 DASH
uploaded chunk 1/2
uploaded chunk 2/2
switching the name to the new release
published: revision 7, 2 chunks uploaded, 1 reused, spent 0.00421 DASH
verifying the published site as a browser would
{
  "status": "published",
  "url": "https://dashabc-test-2612.id.dashhq.org/",
  "content": "dash-manifest:v1:970c6b6a41f90e338d4a4aa514869bba22d9e3cd4f2cefaccb17b63ffdc140a2",
  "revision": 7,
  "uploaded": 2,
  "reused": 1,
  "spent": "0.00421 DASH",
  "verified": true,
  "keyId": 4,
  "remainingKeyBudget": "0.03548 DASH"
}
```

Running the same deploy again printed `the name already shows exactly this content; nothing to
publish` and sent no transaction. A limit below the estimate (`--max-cost 0.0001`) was refused
before anything was sent.

## In a browser

Through the testnet gateway, a first visit loaded and verified in 18.5 s. The nested page and
the way back worked with relative links; `fetch()` of the JSON returned 200 `application/json`,
the PDF 200 `application/pdf` (14,671 bytes) and the SVG 200 `image/svg+xml`; both images
decoded.
