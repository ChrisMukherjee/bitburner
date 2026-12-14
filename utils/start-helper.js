// Design: docs/ram.md
// @ts-check
import { getAllServers } from "/utils/get-all-servers.js";
import { reserveRoom, releaseRoom } from "/utils/ram-reserve.js";
import { keptHacknetHosts } from "/utils/hacknet.js";

// The player's own settings, copied along so loadConfig sees them on another server too.
const USER_CONFIG_FILE = "data/config.json";
const BITNODE_FILE = "data/bitnode.txt"; // read by loadConfig for the per-BitNode settings
const CHALLENGE_STATE_FILE = "data/challenge-state.json"; // read by loadConfig: which challenges apply in this run

/**
 * Starts a one-shot helper script wherever it fits: home first, then the calling script's
 * server, then any other rooted server, most free RAM first. The helper and the files it
 * imports (`files`) are copied over from home when it runs somewhere else.
 * Returns the pid, or 0 if no server has room right now. Then it reserves room for the helper on
 * another server (utils/ram-reserve.js), so the batcher lets it free up for the next try.
 */
export function startHelper(ns, script, files, ...args) {
	return startHelperRam(ns, script, files, ns.getScriptRam(script, "home"), ...args);
}

/**
 * startHelper for a helper that calls NS functions by name (corp/workers/call.js), so the static RAM check can't see them:
 * it is started with `ramNeeded` GB (RunOptions.ramOverride) instead of its static cost, and placed and reserved by that.
 * The game still checks every call against it, so `ramNeeded` must cover each function the helper will call.
 */
export function startHelperRam(ns, script, files, ramNeeded, ...args) {
	const staticRam = ns.getScriptRam(script, "home");
	const options = ramNeeded > staticRam ? { threads: 1, ramOverride: ramNeeded } : 1;
	const here = ns.getHostname();
	const copies = [script, ...files];
	for (const file of [USER_CONFIG_FILE, BITNODE_FILE, CHALLENGE_STATE_FILE]) if (ns.fileExists(file, "home")) copies.push(file);

	// Hacknet servers the hash manager keeps (utils/hacknet.js) are left out: scripts there cost their hashes.
	const kept = keptHacknetHosts(ns);
	const rooted = getAllServers(ns).filter((host) => host !== "home" && !kept.has(host) && ns.hasRootAccess(host));
	const others = rooted
		.filter((host) => host !== here)
		.map((host) => ({ host, freeRam: ns.getServerMaxRam(host) - ns.getServerUsedRam(host) }))
		.filter((entry) => entry.freeRam >= ramNeeded)
		.sort((first, second) => second.freeRam - first.freeRam)
		.map((entry) => entry.host);

	for (const host of ["home", ...(here === "home" ? [] : [here]), ...others]) {
		try {
			if (host !== "home" && !ns.scp(copies, host, "home")) continue;
			const pid = ns.exec(script, host, options, ...args);
			if (pid !== 0) {
				releaseRoom(ns, script);
				return pid;
			}
		} catch {
			// e.g. a darknet server without a session: try the next one
		}
	}
	// Darknet servers need sessions to run on, so they are never reserved.
	reserveRoom(ns, script, ramNeeded, rooted.filter((host) => !ns.dnet.isDarknetServer(host)));
	return 0;
}
