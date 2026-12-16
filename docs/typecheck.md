# Type checking

**Decision:** check scripts with the editor's TypeScript service and the game's own type definitions, one file at a time. Add `// @ts-check` to the top of a script (after its `// Design:` line) and annotate with JSDoc (`/** @param {NS} ns */`). No TypeScript source, no build step, no migration.

**How it works**

- [`NetscriptDefinitions.d.ts`](../NetscriptDefinitions.d.ts) is the game's API typing; filesync refreshes it on connect, so it always matches the game version. [`ns-global.d.ts`](../ns-global.d.ts) makes `NS` available to JSDoc without an import.
- [`jsconfig.json`](../jsconfig.json) covers every script folder (`/utils/x.js` style paths resolve through `paths`), excludes `archive/`, `node_modules/` and `data/`, and sets `noEmit` and `noUnusedLocals`: an unused variable, import or destructured name in a script that opted in is an error, so dead code cannot pile up unnoticed (a constant that something reads from the file's text, like `ROTATION` in `go/go-bot.js`, is exported to pass). `checkJs` is **off** and `strict` is off: only files that opt in with `// @ts-check` are checked, and untyped parameters are not errors.
- Command line check: `npm run typecheck` (`tsc -p jsconfig.json`) from the repo root after `npm install`. It prints nothing when every opted-in file is clean. TypeScript is a pinned dev dependency in [`package.json`](../package.json), so CI and a local run use the same version. GitHub runs `npm ci`, `npm test` and `npm run typecheck` on every push ([`../.github/workflows/test.yml`](../.github/workflows/test.yml)).

**Not synced to the game:** filesync only pushes `.js` and `.txt` (`allowedFiletypes` in [`filesync.json`](../filesync.json)), so the `.d.ts` files and `jsconfig.json` stay on disk. Comments cost no RAM, so `@ts-check` and JSDoc change nothing at runtime.

**Rules**

- Fixes must not change behaviour or RAM. Prefer JSDoc casts (`/** @type {any[]} */ (x)`), `Number(bool)` for boolean arithmetic, or `// @ts-expect-error <reason>` for deliberate cases (an API the typings say returns `void`, a probe for an API that needs a Source-File). Do not add imports or rename NS-like identifiers ([`NETSCRIPT.md`](NETSCRIPT.md)).
- A new script gets `// @ts-check` and must pass. For `ScriptArg` or string-versus-enum noise, cast the one value (`/** @type {any} */`) rather than leaving the file unchecked.

**Current state:** every script outside `archive/` starts with `// @ts-check` and `tsc -p jsconfig.json` is clean. Findings were cleared with JSDoc casts (`/** @type {string} */ (ns.args[0])`, `/** @type {any[][]} */` on mixed-type tables), `Number(bool)` in sort comparators, `// @ts-ignore` on the undocumented APIs in `achievements/exploits/`, and a leading `/` on the `darknet/` imports. Find a script that lost its header with `Get-ChildItem -Recurse -Filter *.js | Select-String -NotMatch -Pattern "@ts-check" -List` (or `grep -L`).

**Rejected:** a TypeScript migration (a compile step between disk and game, and filesync would need to watch built output); `checkJs: true` globally (hundreds of untyped-parameter findings drown the real ones).
