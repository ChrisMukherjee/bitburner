// Design: docs/hacknet.md
// @ts-check
import { hashServersFromInfo } from "/utils/hacknet.js";

/**
 * For startup.js: which hacknet manager has work in this run. Hacknet Nodes make money (hacknet-manager.js); with Hacknet
 * Servers (BitNode 9, or Source-File 9) they make hashes (hash-manager.js). getResetInfo (1GB) is already paid for by startup.js.
 */
/** @param {NS} ns */
export function nodeManagerReady(ns) {
	return !hashServersFromInfo(ns.getResetInfo());
}

/** Hacknet Servers in this run and `hacknetHashes.enabled` (the kill switch) not off. @param {NS} ns */
export function hashManagerReady(ns, config) {
	return config?.hacknetHashes?.enabled !== false && hashServersFromInfo(ns.getResetInfo());
}
