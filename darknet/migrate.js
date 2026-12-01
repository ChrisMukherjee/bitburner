// Design: docs/darknet.md
// @ts-check
import { REPORT_PORT, MIGRATE } from "/darknet/config.js";

const MOVED_AWAY = 351; // the server moved and isn't our neighbour any more (see auth.js)
const MAX_FAILS = 5; // refused calls in a row before giving up

// Pushes one neighbour of the server this runs on until it moves, with as many threads as the crawler gave it
// (the effect scales with threads and charisma). A moved server carries its crawler across gaps in the darknet.
// Reports { kind: "migrate", host, from, moved, calls, progress } to the manager. Arg: the neighbour to push.
// progress is the target's migration progress (0 to 1) from the last call; v3.0.2 returns it, older games don't, so it is null there.
/** @param {NS} ns */
export async function main(ns) {
	const target = String(ns.args[0]);
	const started = Date.now();
	let calls = 0;
	let fails = 0;
	let moved = false;
	/** @type {number | null} */
	let progress = null;
	while (Date.now() - started < MIGRATE.pushMs && fails < MAX_FAILS) {
		if (!ns.dnet.probe().includes(target)) { moved = true; break; }
		const result = await ns.dnet.induceServerMigration(target);
		calls++;
		progress = migrationProgress(result, progress);
		if (result.code === MOVED_AWAY) { moved = true; break; }
		fails = result.success ? 0 : fails + 1;
	}
	ns.getPortHandle(REPORT_PORT).tryWrite(JSON.stringify({
		kind: "migrate", host: target, from: ns.getHostname(), moved, calls, progress, at: Date.now(),
	}));
}

/** The migration progress a reply carries (v3.0.2+), else the last value seen; null when the game doesn't report it. */
export function migrationProgress(result, last = null) {
	const value = result && /** @type {{ progress?: unknown }} */ (result).progress;
	return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : last;
}
