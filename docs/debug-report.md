# Debug report

[`../tools/debug-report.js`](../tools/debug-report.js) and [`../utils/pass-log.js`](../utils/pass-log.js) (port 37).

## The problem

Most work is done by one-shot passes (player-work, Bladeburner, the route estimate): they run for a moment on whichever server has
room and exit, so their log is gone by the time anyone looks. Earlier scripts left `.txt` files with the last result,
which could be read in game and pasted into a chat. State here lives on ports, which is right for scripts but awkward for a person.

## Decision

- A one-shot keeps the lines of its last pass on **port 37** (`postPass`), a few short lines per script, timestamped.
- `run /tools/debug-report.js` (alias `debug-report`) prints everything worth pasting to the terminal once it is done, and
  keeps the same text in **one file**, `data/debug-report.txt`: the run (BitNode, Source-Files, home, factions), what is
  running, the last pass of every one-shot, `data/startup-why.txt` (why startup.js did not start something),
  `data/node-eta.txt`, `data/config.json`, and the raw content of every port the scripts use (a test checks the list against
  the README's ports table). The alias used to `cat` the file right after `run`, which printed the previous report: `run`
  returns before the script has written it.
- Reads only, 5.5GB, run by hand when something looks wrong. `--full` lifts the length limits.
- Workers (any script under a `workers/` folder) are listed one line per script: copies, threads and their first arguments
  (the targets). A busy batcher runs thousands of copies with distinct arguments, and listing each one buried the report;
  `--full` lists every copy. The file is rewritten only when the report runs, so an old `data/debug-report.txt` shows its
  date on the first line.

## Why not a text file per script

Files belong to one server (a pass on another server would have to `scp` its file home), and a stale file reads as current.
Ports are free, shared by every server and cleared by a reset, so the data is always about this run. The one file the report
writes is for people, not scripts.

## Current state

Passes posting today: `player-work.js`, `bb-manage.js`, `bb-pass.js`, `node-eta.js`. Add `postPass(ns, ns.getScriptName(), lines)`
at the end of any other one-shot worth debugging (buy-augs, the home upgrade buyers, join-factions, auto-backdoor).
Long-running scripts keep their own log (`tail`), and the batcher, gang and stock summaries are already in the port dump.
