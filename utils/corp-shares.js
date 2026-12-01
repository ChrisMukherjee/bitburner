// Design: docs/corporation.md
// @ts-check

/** corp/corp-manager.js posts its summary here; once public it carries `shares` (corp/plan.js shareCash). */
const CORP_SUMMARY_PORT = 48;
/** A posting older than this is not trusted (the manager posts every pass, a market cycle or two apart). */
const FRESH_MS = 5 * 60_000;

/**
 * What the player's corporation shares would raise if sold now, as the corporation manager last posted it (port 48), or 0:
 * no corporation, not public, the sale cooldown running, `corp.shareSales.enabled` off, or the posting over 5 minutes old.
 * The augmentation planner counts it like stocks, and auto-reset.js sells only what the batch needs before buying. 0GB.
 * @param {NS} ns
 */
export function readShareCash(ns, now = Date.now()) {
	try {
		const shares = JSON.parse(String(ns.peek(CORP_SUMMARY_PORT)))?.shares;
		return shares && now - shares.time < FRESH_MS && shares.cash > 0 ? shares.cash : 0;
	} catch {
		return 0;
	}
}
