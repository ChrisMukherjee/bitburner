// Design: docs/corporation.md
// @ts-check
import { sharesForCash } from "/corp/formulas.js";

/**
 * Sells the fewest of the player's corporation shares that raise `cash` (corp/formulas.js sharesForCash, from the game's
 * share sale formula), at most all but one; "all" sells all but one. The money goes to the player with no tribute.
 * singularity/auto-reset.js runs it before buying augments, for what the batch needs beyond cash and stocks; a player
 * without auto-reset can run it by hand. Exits with a message when there is no public corporation or the 1-hour sale
 * cooldown is running.
 *
 *   run /corp/workers/sell-shares.js 2e12     raise $2t
 *   run /corp/workers/sell-shares.js all      all but one share
 * @param {NS} ns
 */
export async function main(ns) {
	const arg = String(ns.args[0] ?? "");
	const cash = arg === "all" ? Infinity : Number(arg);
	if (!(cash > 0)) {
		ns.tprint("[corp] usage: run /corp/workers/sell-shares.js <cash> | all");
		return;
	}
	let corp;
	try {
		corp = ns.corporation.getCorporation();
	} catch {
		ns.tprint("[corp] no corporation: no shares to sell.");
		return;
	}
	if (!corp.public) {
		ns.tprint("[corp] the corporation isn't public: its shares can't be sold yet.");
		return;
	}
	if (corp.shareSaleCooldown > 0) {
		ns.tprint(`[corp] shares were sold within the hour: about ${Math.ceil(corp.shareSaleCooldown / 300)} min until the next sale.`);
		return;
	}
	const { shares, proceeds } = sharesForCash(cash, corp);
	if (shares <= 0) {
		ns.tprint("[corp] nothing to sell (only the last share is left).");
		return;
	}
	ns.corporation.sellShares(shares);
	const ownedBefore = corp.numShares / corp.totalShares;
	const ownedAfter = (corp.numShares - shares) / corp.totalShares;
	ns.tprint(`[corp] sold ${ns.format.number(shares)} shares for about $${ns.format.number(proceeds)}; you own ${(ownedAfter * 100).toFixed(2)}% now.`);
	recordSale(ns, { time: Date.now(), shares, proceeds, ownedBefore, ownedAfter });
}

/** The file corp-manager.js reads so its status line can say why the owned share fell (the sale itself only prints once). */
export const SALES_FILE = "data/corp-share-sales.json";

/**
 * Appends a sale to the record (the last 10 are kept).
 * @param {NS} ns
 * @param {{ time: number, shares: number, proceeds: number, ownedBefore: number, ownedAfter: number }} sale
 */
export function recordSale(ns, sale) {
	/** @type {any[]} */
	let sales = [];
	try {
		const old = JSON.parse(String(ns.read(SALES_FILE)) || "[]");
		if (Array.isArray(old)) sales = old;
	} catch {
		// an unreadable record starts a new one
	}
	sales.push(sale);
	ns.write(SALES_FILE, JSON.stringify(sales.slice(-10)), "w");
}
