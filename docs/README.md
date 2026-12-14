# Design notes

Short notes on **why** the scripts work the way they do: the decision, the tradeoffs that led to it,
and what was ruled out. The code and its header comments say *what* a script does and how to run it;
[`../README.md`](../README.md) is the overview. These notes are for the next person (or agent) about to
change a script, so they don't undo a choice that was made on purpose.

## Docs

- [`batcher.md`](batcher.md): just-in-time multi-target batching, target ranking, Formulas.exe optional.
- [`xp-farm.md`](xp-farm.md): spare RAM into weaken threads for hacking XP, yields to share (except while the route waits for hacking exp).
- [`grafting.md`](grafting.md): when the player grafts augmentations (BitNode 10 or Source-File 10): never interrupt, only what the factions do not sell while busy, anything when idle, budget beyond the reset's planned buys
- [`route-focus.md`](route-focus.md): what the hacking route waits for right now (invite level, Red Pill rep, daemon level), posted on port 44, so the spare RAM, the player's faction pick, the gang invite and the sleeves follow it.
- [`startup.md`](startup.md): one priority list, stages from home RAM, running off home, skipping what can't run.
- [`config.md`](config.md): one settings file with presets and per-player overrides, instead of per-BitNode copies.
- [`aug-reset.md`](aug-reset.md): when to buy and install augments (value per hour of run).
- [`player-work.md`](player-work.md): one script owns the player; start stage stand-in, short passes, focus, gang invite, gym.
- [`combat-training.md`](combat-training.md): raising the combat stats the fastest way there is now (gym, a multi-stat crime or Bladeburner's Training), from the game's rates.
- [`player-work-goals.md`](player-work-goals.md): real rep goals, which city factions to join, the goals and plan helpers.
- [`expected-income.md`](expected-income.md): not a design note; what each money source (hacking, hacknet, gang, sleeves, Bladeburner, corporation) should earn with neutral multipliers and in BitNode 3, from the game's formulas, for judging a run.
- [`bitnode-order.md`](bitnode-order.md): not a design note; a guide to the order of every BitNode for a new save (the default `bitnodePlan`), what each Source-File gives and unlocks here, how to set the route.
- [`NETSCRIPT.md`](NETSCRIPT.md): not a design note; the coding rules and port list to follow when writing scripts.
- [`typecheck.md`](typecheck.md): `// @ts-check` plus JSDoc against the game's typings, opt in per file, nothing synced to the game.
- [`testing.md`](testing.md): Node's built-in test runner on the game scripts as they are, a fake `ns`, regression tests for fixed bugs, test kinds and what to do when a test fails, the mutation check.
- [`ram.md`](ram.md): static RAM rules, one-shot helpers and where they run.
- [`darknet.md`](darknet.md): hint-driven cracking, earning, stasis links, no backdoors.
- [`stocks.md`](stocks.md): how the game's market works, cost-aware longs, the cycle clock, 4S or estimates, rotation, cash for other buyers, measuring the trader, what is left (shorts).
- [`go-bot.md`](go-bot.md): Monte Carlo search at 0GB, opponent rotation, Illuminati on 5x5.
- [`gang.md`](gang.md): gang manager: combat gang by default, the game's exact formulas, per-member growth planning (earn or train, ascension cycles), territory outlook, equipment payback, and how to measure it.
- [`api-advice.md`](api-advice.md): what the scripts tell you when an API or item a BitNode unlocks is missing (what, what they do meanwhile, what to do), once per run, with the audit of every fallback.
- [`reminders.md`](reminders.md): what a run without the Singularity API is told to do by hand, and why it is a one-shot.
- [`debug-report.md`](debug-report.md): why one-shots keep their last result on a port and one tool writes it to a file to paste.
- [`bitnode-mults.md`](bitnode-mults.md): BitNode multipliers saved once per run and read at 0GB, 1 when unknown.
- [`challenges.md`](challenges.md): challenge achievements as named config overrides; the home RAM and core cap for BN1, sleeves off for BN10, and `forbid` (no Bladeburner division for BN6/BN7, no gang for BN2) with auto-retiring.
- [`bladeburner.md`](bladeburner.md): state manager, action pass, route estimate, gym via player-work, state on a port.
- [`sleeves.md`](sleeves.md): sleeve manager: one job per sleeve from the run's state (shock and sync, training, the gang's karma, Bladeburner contracts, faction and company rep, cash crime), refusals fall back, buying sleeves, memory and augmentations by spending stage, keeping BitNode 10 open while the next Covenant sleeve is worth the wait, the BN10 challenge, and why the work is split into small workers.
- [`corporation.md`](corporation.md): corporation manager: the in-game guide's three divisions through the four investment rounds, going public, dividends and bribes; every corporation call through one worker started with exactly the RAM its batch needs; research phases, the stuck-setup offer rule, product pricing before Market-TA.II.
- [`hacknet.md`](hacknet.md): hacknet nodes for money and hacknet servers for hashes: growth by payback within the run's time left, every hash upgrade valued in money against selling, hacknet RAM kept free of scripts, hashes cashed out before an install.
- [`install-persistence.md`](install-persistence.md): what an augmentation install keeps per mechanic (gang, Bladeburner, favor, stock access...) and what the scripts do with it.

## Writing one

- One file per area, named after the script or mechanic. Keep it to a page: the decision, why, the
  tradeoffs and alternatives that were rejected, and the current state. Leave out history that no
  longer matters, flag lists (those belong in the script header) and anything that will go stale fast.
- Update the note in the same change as the code when a decision changes. Delete parts that stop being true.
- Link the note from the script's header comment (`// Design: docs/<name>.md`) and list it above.
- Relative links only, to paths that exist; in-game commands and `data/` files stay plain code.
