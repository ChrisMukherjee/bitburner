// Design: docs/hacknet.md
// @ts-check
// Hacknet Servers (BitNode 9, or Source-File 9 anywhere): the capability check and the hash manager's post on HACKNET_PORT,
// which says which hacknet servers keep their RAM from the other scripts. 0GB (ports only, and a getResetInfo the caller has).

/** Port hacknet/hash-manager.js posts on: { time, title, script, lines, keep } (see docs/NETSCRIPT.md). */
export const HACKNET_PORT = 50;
// A post older than this is ignored, so a stopped hash manager can't keep RAM from the scripts for ever.
const MAX_AGE_MS = 2 * 60_000;

/**
 * Whether hacknet purchases are Hacknet Servers (hashes) rather than Hacknet Nodes (money) in this run: the game's
 * hasHacknetServers, BitNode 9 or any level of Source-File 9, unless the BitNode's advanced options disable them. Pure, 0GB.
 * @param {{ currentNode: number, ownedSF: Map<number, number>, bitNodeOptions?: { disableHacknetServer?: boolean } }} info ns.getResetInfo()
 */
export function hashServersFromInfo(info) {
	if (info.bitNodeOptions?.disableHacknetServer) return false;
	return info.currentNode === 9 || (info.ownedSF.get(9) ?? 0) > 0;
}

/**
 * True for a Hacknet Server's hostname. The game names every one `hacknet-server-<index>` (purchaseHacknet) and they can't be
 * renamed. They are rooted and have RAM, but the hacking getters (getServerMaxMoney and the like) throw on them, so anything
 * that walks every server and asks those must skip them. 0GB (no ns call).
 * @param {string} host
 */
export function isHacknetServer(host) {
	return String(host).startsWith("hacknet-server-");
}

/** The hash manager's post, or null when there is none or it is stale. @param {NS} ns */
export function readHacknet(ns) {
	try {
		const post = JSON.parse(String(ns.peek(HACKNET_PORT)));
		return post && typeof post === "object" && Date.now() - (post.time ?? 0) <= MAX_AGE_MS ? post : null;
	} catch {
		return null;
	}
}

/**
 * Hacknet servers whose RAM the other scripts leave alone: scripts on a hacknet server cut its hashes by the share of RAM they
 * use. Empty when the hash manager isn't running (nothing then spends the hashes, so the RAM may as well run scripts).
 * @param {NS} ns @returns {Set<string>}
 */
export function keptHacknetHosts(ns) {
	const keep = readHacknet(ns)?.keep;
	return new Set(Array.isArray(keep) ? keep.map(String) : []);
}

/** Posts the hash manager's state (replaces the last post). @param {NS} ns @param {object} post */
export function postHacknet(ns, post) {
	ns.clearPort(HACKNET_PORT);
	ns.writePort(HACKNET_PORT, JSON.stringify({ ...post, time: Date.now() }));
}
