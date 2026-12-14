// Design: docs/hacknet.md
// @ts-check
import { corpApiFromInfo } from "/utils/corporation.js";
import { hashServersFromInfo } from "/utils/hacknet.js";
import { UPGRADE, UPGRADE_DATA, moneyPerHash } from "/hacknet/hash-plan.js";

/**
 * One-shot, run by singularity/install-augs.js just before an install: the install wipes the hashes (and the cash), so they go
 * where something survives it. Corporation funds while they beat selling (the corporation is kept), then the rest sold for
 * money, which the home RAM and core buyers that run next can spend. Exits quietly without hashes.
 *   run /hacknet/workers/cash-out.js
 */
/** @param {NS} ns */
export async function main(ns) {
	const info = ns.getResetInfo();
	if (!hashServersFromInfo(info) || !(ns.hacknet.numHashes() > 0)) return;
	const corp = corpApiFromInfo(info) && ns.corporation.hasCorporation();
	let funds = 0;
	while (corp) {
		const price = ns.hacknet.hashCost(UPGRADE.corpFunds);
		const prices = { [UPGRADE.money]: ns.hacknet.hashCost(UPGRADE.money) };
		if (!(price <= ns.hacknet.numHashes()) || UPGRADE_DATA[UPGRADE.corpFunds].gives / price <= moneyPerHash(prices)) break;
		if (!ns.hacknet.spendHashes(UPGRADE.corpFunds, "", 1)) break;
		funds++;
	}
	const lot = ns.hacknet.hashCost(UPGRADE.money);
	const lots = Math.floor(ns.hacknet.numHashes() / lot);
	const sold = lots > 0 && ns.hacknet.spendHashes(UPGRADE.money, "", lots);
	const parts = [];
	if (funds > 0) parts.push(`$${ns.format.number(funds * UPGRADE_DATA[UPGRADE.corpFunds].gives)} to corporation funds`);
	parts.push(sold ? `$${ns.format.number(lots * UPGRADE_DATA[UPGRADE.money].gives)} cash from ${ns.format.number(lots * lot)} hashes` : "nothing left to sell");
	ns.tprint(`[hash] before the install: ${parts.join(", ")}.`);
}
