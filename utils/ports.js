// @ts-check
/**
 * Reads what another script posted on a port, safely. A port that nothing was written to answers "NULL PORT DATA", and a
 * script that died mid-write can leave anything, so a bare JSON.parse(ns.peek(port)) throws in the reader (it stopped the
 * sleeve manager once). Costs nothing beyond the ns.peek the caller already pays for (0.1GB).
 *
 * Objects written as objects (ns.writePort(port, { ... })) come back from peek as objects, strings as strings: both work.
 */

/**
 * The JSON object (or array) on `port`, or null when nothing readable is there.
 * @param {NS} ns
 * @param {number} port
 * @returns {any}
 */
export function peekJson(ns, port) {
	try {
		const raw = ns.peek(port);
		const value = typeof raw === "string" ? JSON.parse(raw) : raw;
		return value && typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}

/**
 * The same, but only while its `time` field is within `maxAgeMs` of `now`, else null.
 * @param {NS} ns
 * @param {number} port
 * @param {number} maxAgeMs
 * @param {number} [now]
 * @returns {any}
 */
export function peekFresh(ns, port, maxAgeMs, now = Date.now()) {
	const posted = peekJson(ns, port);
	return posted && now - (posted.time ?? 0) < maxAgeMs ? posted : null;
}
