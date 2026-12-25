# EngiScroll: Publish Website to Dash Platform

The scroll `publish-website-to-dash-platform` (repository `Patternity/publish-website-to-dash-platform`)
packages this tool for AI agents in the EngiScrolls format (manifest 2.0.0, validated with
`npm run package:validate` of EngiScrolls).

An agent with the scroll walks the user through: finding or building the site, `validate`, the
identity and name, a deploy key, `estimate`, the user's explicit approval, `deploy`, verification,
the address, and optionally the GitHub Actions workflow. The scroll's `AGENTS.md` sets the
boundaries: a yes per paid command, mainnet only on request with a spending limit, no keys in chat,
no hidden creation of identities, names or keys.

The scroll holds no code; it runs this tool from a pinned revision. Its references repeat the
costs, limitations and troubleshooting of this repository in the form an agent needs.
