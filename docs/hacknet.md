# Hacknet: nodes for money, servers for hashes

Two managers, one per kind of hacknet purchase, and [`../startup.js`](../startup.js) runs the one this run has
([`../hacknet/ready.js`](../hacknet/ready.js)). Hacknet Nodes make money: [`../hacknet/hacknet-manager.js`](../hacknet/hacknet-manager.js).
Hacknet Servers (BitNode 9, or any level of Source-File 9, unless the BitNode's options disable them) make hashes:
[`../hacknet/hash-manager.js`](../hacknet/hash-manager.js), with the economics in [`../hacknet/hash-plan.js`](../hacknet/hash-plan.js).
Kill switch: `hacknetHashes.enabled: false`. `mechanicGates` leaves either out where `HacknetNodeMoney` is below 0.1.

## Facts the design rests on (bitburner-src v3.0.0 to v3.0.2, `src/Hacknet/`)

- A server makes `0.001 x level x 1.07^log2(RAM) x (1 + (cores-1)/5) x (1 - RAM used / RAM)` hashes a second, times the
  player's `hacknet_node_money` and the BitNode's `HacknetNodeMoney`. Scripts running on a hacknet server take its hashes
  away in proportion to the RAM they use: a full server makes nothing.
- Upgrades cost money: level `500k x 1.1^level`, RAM `RAM x 200k x 1.4^log2(RAM)`, cores `1m x 1.55^(cores-1)` (each times the
  player's cost multiplier), cache `10m x 1.85^(cache-1)` (no multiplier). The n-th server costs `50k x 3.2^(n-1)`; 20 at most.
- Storage is `32 x 2^cache` hashes per server. Hashes over the total are **sold for money by the game** (as Sell for Money),
  so nothing is ever wasted; storage only limits which upgrades can be saved for.
- Sell for Money is a flat 4 hashes for $1m. Every other upgrade costs `perLevel x (level + 1)` and rises by `perLevel` each
  purchase: corporation funds 100 ($1b), contracts 25, max money and min security 50 (2%), study and gym 50 (+20% exp),
  research 200 (1,000 points in every division), Bladeburner rank and skill points 250 (100 rank, 10 points), company favor 200.
- An install wipes the servers, the hashes and every hash upgrade's level and effect.
- Hacknet servers are named `hacknet-server-<n>`, show up in every scan, are rooted and have RAM, but the hacking getters
  (`getServerMaxMoney` and the like) throw on them. `isHacknetServer` in [`../utils/hacknet.js`](../utils/hacknet.js) lets the
  batcher's target check ([`../utils/targets.js`](../utils/targets.js)) and the XP farm skip them by name, at 0GB.

## Decisions

- **Hashes are valued in money, and Sell for Money is the floor.** Each upgrade the run can use gets a money value from live
  state (`hashSinks`); the best one per hash that beats $250k is bought when the hashes cover it, otherwise its price is kept
  back while it fits the storage and the hash rate reaches it before the run ends; everything else is sold at once, so the
  cash compounds into more servers. Values:
  - corporation funds: $1b counted as $1b, while a corporation exists (it beats selling until the 40th purchase);
  - a coding contract: its expected money reward (the game's formula at the average difficulty, times the chance the reward
    is money; rep rewards count as nothing), only while [`../contracts/solve-contracts.js`](../contracts/solve-contracts.js) runs;
  - max money on the batcher's main target: 2% of that target's share of the batcher's income for the rest of the run;
  - Bladeburner rank, study and gym: the seconds they save times what a second of the run earns (money plus hashes). Rank
    saves `100 / measured rank rate` while the division runs (`state` "run" on port 36); study and gym save
    `0.2 / (current mult + 0.2)` of the phase, and the phase's length so far (how long the manager has seen player-work.js
    studying or at the gym, port 35) stands in for what is left of it.
  `hacknetHashes.weights` scales each value (0 turns one off).
- **Not bought: corporation research, Bladeburner skill points, company favor, minimum security.** No money price the scripts
  can measure yet (research would need the corporation's research phase and rate, skill points the Bladeburner skill model,
  favor a company-work plan, security the batcher's timing). Rejected: a fixed share of hashes for them, which is a guess
  dressed up as a rule.
- **Growth by payback, at the floor value.** Each level, RAM and cores step and a new server (priced as the package of upgrades
  that makes it pay, as the node manager does for nodes) is ranked by `cost / (extra hashes a second x $250k)`. The shortest is
  bought while it pays back within `paybackShare` (0.5) of the time left in the run, and fits `hacknetBuying`'s reserve and
  `maxFraction` of cash. The floor value understates hashes that go to better upgrades, so growth errs cautious.
- **Under the reserve, buys that refill it sooner** (`reservePaybackLimit`). A fresh run starts with a few $k, and the
  "early" stage keeps $1m, so the first server ($50k, paying back in minutes) waited until the player had $1m from elsewhere.
  Buying something that costs c and adds g a second gets the cash back to the reserve R sooner than waiting exactly when
  `c / g < (R - cash) / income` (income: script income plus the hashes at the money rate), so such a buy may use any cash
  (less a Covenant sleeve saving) and never delays what the reserve is kept for. Rejected: a lower "early" reserve, which
  would also free cash for slow buys and for the node manager.
- **Time left in the run** (`runHorizonSeconds`): the median length of the last five runs in `data/reset-log.json` that lasted
  longer than this one so far, less this run's age; with none (no history, or a run longer than any before), as long again
  as the run has lasted; never under `minHorizonMinutes` (60). Runs that ended sooner say nothing about one still going:
  counting them pinned a long run at the floor, and growth stopped at a 30-minute payback hours into it. Rejected: the node
  manager's fixed `maxPaybackSeconds` stages, which are about scripts' income and stop buying exactly where hacknet is the
  income (BitNode 9 has no purchased servers and hacking pays 0.1%).
- **Hacknet RAM stays free of scripts by default.** Hacknet servers show up in every scan and were filling with batcher, share
  and XP-farm threads, costing their hashes. The manager posts on port 50 which servers keep their RAM; `buildRamPool`,
  `startHelper` and startup.js's placement skip them while the post is fresh (2 minutes), so a stopped manager lends them
  back. `lendRam: "auto"` lends a server when the network's scripts earn more per GB (hacking income over their usable RAM,
  idle RAM included) than its hashes at the money rate; `true` or `false` force it. Scripts already there finish and are not
  replaced; startup's long-running ones move at the next `startup --restart`.
- **Before an install** [`../singularity/install-augs.js`](../singularity/install-augs.js) runs
  [`../hacknet/workers/cash-out.js`](../hacknet/workers/cash-out.js) first: corporation funds while they beat selling (the
  corporation is kept), then the rest sold, which the home buyers then spend.
- **Formulas.exe is not needed.** Prices are exact from the game's constants and the player's cost multipliers; the production
  multiplier is measured off a server that makes hashes (falling back to the player and BitNode multipliers, which read 1
  without Source-File 5). No Advice entry: without hacknet servers the node manager does the job, and the route plan says
  when BitNode 9 comes.

## Current state

- Simulated in [`../tests/hacknet-hashes.test.mjs`](../tests/hacknet-hashes.test.mjs) against the game's formulas; running
  in game since 2026-12-14 (the reserve rule above came from its first fresh run).
- Growth depends on run length: at the money rate the 8th server pays back in about 3.3 hours (without hacknet augments), so
  it comes about 7 hours into a run. BitNode 9 runs were ending after 1 to 3 hours because the reset rule counted only hacking
  income and read the hashes as $0/s; it now counts every money source ([`aug-reset.md`](aug-reset.md), "Income counts every
  money source").
- RAM: hash-manager.js 10.1GB (v3.0.0's `getHashUpgrades` costs 0.5GB, 0 from v3.0.2), cash-out.js 4.1GB for a moment.
