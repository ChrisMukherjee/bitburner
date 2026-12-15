// @ts-check
import { peekJson } from "/utils/ports.js";

const STOCK_SUMMARY_PORT = 26; // stock-trader.js posts its positions' value here (cleared by --liquidate)
const MAX_AGE_MS = 5 * 60_000;

/**
 * The value of the stock positions stock-trader.js holds, as it last posted it, or 0 when there is none or the post is older than
 * five minutes. The buyers count it as cash they can raise (buy-augs.js, workers/aug-buyer.js, workers/faction-goals.js).
 * @param {NS} ns
 */
export function postedStockValue(ns) {
	const summary = peekJson(ns, STOCK_SUMMARY_PORT);
	return summary && Date.now() - summary.time < MAX_AGE_MS && summary.value > 0 ? summary.value : 0;
}
