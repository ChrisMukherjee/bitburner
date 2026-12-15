# hacknet/

Hacknet Nodes (money) and Hacknet Servers (hashes). startup.js runs one manager or the other: hash-manager.js where
hacknet purchases are servers (BitNode 9, or Source-File 9), hacknet-manager.js everywhere else. Design:
[`docs/hacknet.md`](../docs/hacknet.md). `mem <script>` in game gives the exact RAM cost.

| Script | What it does | Flags | Requires | RAM |
| --- | --- | --- | --- | --- |
| [`hacknet-manager.js`](hacknet-manager.js) | Hacknet Nodes: buys the upgrade with the shortest payback while it fits the budget and the current stage's payback limit; stands down once the nodes make hashes | none | Formulas (opt), SF5 (opt) | 7.3GB |
| [`hash-manager.js`](hash-manager.js) | Hacknet Servers: buys servers, levels, RAM and cores by payback (within half the time left in the run, from `data/reset-log.json`; under the stage's cash reserve only buys that pay back before income would refill it), spends hashes on the upgrade worth most in money (corporation funds, coding contracts, the batcher target's max money, Bladeburner rank, study or gym while they run) and sells the rest, buys cache when an upgrade needs the storage, and keeps scripts off its servers' RAM unless they earn more per GB (`hacknetHashes` in the config, kill switch `enabled`). Status line on port 50 | none | none; SF5 (opt) | 10.1GB |
| [`hash-plan.js`](hash-plan.js) | The game's hacknet server formulas and the decisions for hash-manager.js (growth options, the run's time left, what each hash upgrade is worth, what to save for or sell, which servers keep their RAM). Pure functions | none | none | 0GB |
| [`ready.js`](ready.js) | `nodeManagerReady` and `hashManagerReady` for startup.js: which manager has work in this run | none | none | 1GB |
| [`workers/cash-out.js`](workers/cash-out.js) | One-shot run by install-augs.js before an install: hashes to corporation funds while that beats selling, the rest to cash | none | none | 4.1GB, for a moment |
