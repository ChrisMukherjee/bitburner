// Design: docs/bitnode-mults.md
// @ts-check
import { readGates, postGate } from "/singularity/ready.js";
import { bitnodeMults } from "/utils/bitnode-mults.js";
import { bitnodeMultsAccess, MULTS_GATE } from "/utils/sf5.js";

const TOLD_GATE = "hack-worth-told";
const WAIT_GATE = "hack-worth-wait";
const WAIT_MS = 120_000; // how long to wait for the multipliers to be saved before starting the batcher anyway

/**
 * For startup.js: false when hacking pays almost nothing in this BitNode, so the batcher's RAM is left to share and the XP
 * farm. That is when `hackWorth` below (money per GB of RAM against a BitNode with every multiplier at 1) is under
 * `hackWorth.minWorth` (needs the saved BitNode multipliers, so BitNode 5 or Source-File 5; without them hacking is assumed
 * worth it). Overrides: `hackWorth.enabled: false`, or
 * "hack/batcher.js" in `mechanicGates.force` (or `mechanicGates.enabled: false`) in the config.
 * With the multipliers available but not saved yet, it waits for tools/save-bitnode-mults.js (at most WAIT_MS), so the
 * batcher isn't started a moment before the answer is known. 1GB (getResetInfo).
 */
/** @param {NS} ns */
export function batcherReady(ns, config) {
	if (!config.hackWorth?.enabled || !config.mechanicGates?.enabled || config.mechanicGates.force?.includes("hack/batcher.js")) return true;
	const mults = bitnodeMults(ns);
	if (!mults.known) {
		if (!bitnodeMultsAccess(ns).available || readGates(ns)[MULTS_GATE]?.done) return true; // nothing to learn
		const since = readGates(ns)[WAIT_GATE]?.time;
		if (since === undefined) { postGate(ns, WAIT_GATE, { waiting: true }); return false; }
		return Date.now() - since > WAIT_MS;
	}
	const worth = hackWorth((name) => mults.get(name));
	if (worth >= config.hackWorth.minWorth) return true;
	if (!readGates(ns)[TOLD_GATE]) {
		postGate(ns, TOLD_GATE, { told: true });
		ns.tprint(`startup: hack/batcher.js not started: hacking pays ${(worth * 100).toFixed(2)}% of the usual per GB of RAM in this ` +
			"BitNode (hackWorth in the config; " +
			"set hackWorth.enabled to false, or add hack/batcher.js to mechanicGates.force, to hack anyway).");
	}
	return false;
}

/**
 * True when the saved BitNode multipliers say hacking pays almost nothing here (the same test batcherReady uses, without
 * its waiting or message). False when unknown, so a run without Source-File 5 never counts as one. 0GB.
 */
/** @param {NS} ns */
export function hackIsWorthless(ns, config) {
	if (!config.hackWorth?.enabled || !config.mechanicGates?.enabled || config.mechanicGates.force?.includes("hack/batcher.js")) return false;
	const mults = bitnodeMults(ns);
	return mults.known && hackWorth((name) => mults.get(name)) < config.hackWorth.minWorth;
}

/**
 * Share of a batch's RAM-time that each kind of thread takes, from the game's formulas (v3.0.0: 1.7GB hack and 1.75GB
 * grow/weaken threads; hack:grow:weaken times 1:3.2:4; 0.002 / 0.004 security per hack / grow thread, 0.05 per weaken) for
 * the targets the batcher picks (hacking level 800-3,000, stealing 25-75% a batch): hack 4-14%, grow 76-86%, weaken 9-10%.
 * Grow threads dominate because they run 3.2 times as long as hack threads and a server needs many to refill.
 */
export const BATCH_RAM_SPLIT = { hack: 0.07, grow: 0.835, weaken: 0.095 };

/**
 * Money a batcher makes per GB of RAM in this BitNode, as a share of a BitNode with every multiplier at 1. 0GB.
 * `get(name)` reads one multiplier. A batch steals a share of the server's max money (ServerMaxMoney, then
 * ScriptHackMoneyGain on what reaches the player), and needs 1/ScriptHackMoney times the hack threads, 1/ServerGrowthRate
 * times the grow threads and 1/ServerWeakenRate times the weaken threads, each weighted by its share of the RAM
 * (BATCH_RAM_SPLIT). So ScriptHackMoney alone costs little, and BitNode 3 (max money 0.04, growth 0.2) comes to about 0.9%.
 * The hacking level multiplier is left out: the level grows during the run and the batcher picks targets to match it.
 * @param {(name: string) => number} get
 */
export function hackWorth(get) {
	const pot = get("ServerMaxMoney") * get("ScriptHackMoneyGain");
	if (!(pot > 0)) return 0;
	const threads = { hack: get("ScriptHackMoney"), grow: get("ServerGrowthRate"), weaken: get("ServerWeakenRate") };
	let ram = 0;
	for (const [kind, rate] of Object.entries(threads)) {
		if (!(rate > 0)) return 0;
		ram += BATCH_RAM_SPLIT[kind] / rate;
	}
	return pot / ram;
}
