# Contributing

Issues and pull requests are welcome. The scripts target **Bitburner v3.0.x**; check
[`AGENTS.md`](AGENTS.md) first, it holds the project rules (API version, folder layout, fallbacks,
settings, versioning old scripts) and applies to people as much as to tools.

## Before you open a pull request

```sh
npm install
npm test            # the test suite, Node 22+ (see tests/README.md)
npm run typecheck   # tsc over every script that starts with // @ts-check
```

GitHub runs both on every push.

## What a change needs

- A new script starts with `// @ts-check` (after its `// Design:` line, if any) and JSDoc types.
- A bug fix comes with a test that fails without the fix; new decision logic comes with tests.
- The READMEs and `docs/` notes that describe the behaviour change in the same pull request. Every script is listed in its folder's `README.md`.
- Settings that differ per player or BitNode go in [`config.js`](config.js), not in the script. A script that needs an unlocked API (Singularity, Formulas, a Source-File) must still work without it, or exit cleanly and say why.
- Keep RAM in mind: the game charges every script for each `ns` function it names, so check the cost of a script you change (see [`docs/ram.md`](docs/ram.md)).

## Reporting a problem

Use the bug report template. Include the game version, your home RAM and the output of `debug-report`.
