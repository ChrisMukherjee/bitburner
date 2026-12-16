// Design: docs/aug-reset.md
// @ts-check
/**
 * Where this run's money comes from, for the augment weights (see "Income mix" in docs/aug-reset.md).
 * postIncomeMix reads the game's money-by-source totals (1GB) and posts the positive ones on port 38;
 * utils/config.js reads that port (0GB) and scales each money stat's weight by its source's portion.
 * Only buy-augs.js imports this file, so the 1GB isn't charged to every script that loads the config.
 *   { time, sinceInstall: { hacking: 1.2e9, gang: 4e9, ... }, sinceStart: { ... } }
 */
export const INCOME_MIX_PORT = 38;

/** @param {NS} ns */
export function postIncomeMix(ns) {
	const sources = ns.getMoneySources();
	const post = { time: Date.now(), sinceInstall: earnings(sources.sinceInstall), sinceStart: earnings(sources.sinceStart) };
	ns.clearPort(INCOME_MIX_PORT);
	ns.writePort(INCOME_MIX_PORT, JSON.stringify(post));
	return post;
}

/** The sources that earned money (expenses and "total" left out). */
function earnings(source) {
	const out = {};
	for (const [key, amount] of Object.entries(source ?? {})) if (key !== "total" && amount > 0) out[key] = amount;
	return out;
}

// --- Income from every money source, for the reset rule ---

/**
 * Sources whose money isn't income the reset rule may count on: stock trading (its positions are counted as cash already, and a
 * sale only turns them into cash).
 */
const NOT_INCOME = new Set(["stock"]);

/** Money earned since the install from every source that counts as income (a sinceInstall map from the post). Pure. */
export function earnedTotal(sinceInstall) {
	let total = 0;
	for (const [key, amount] of Object.entries(sinceInstall ?? {})) {
		if (key !== "total" && !NOT_INCOME.has(key) && Number.isFinite(amount) && amount > 0) total += amount;
	}
	return total;
}

/**
 * Income from every source ($/s), measured on the game's own money-by-source totals: hacking, hacknet (node money and hashes
 * sold), contracts, the darknet, Bladeburner, crime, work, a gang, corporation dividends... The batcher's posted rate
 * (utils/income.js) only sees hacking, so a run that earns elsewhere (hacknet in BitNode 9) read as $0/s and the reset rule
 * saw nothing to gain by waiting. Pure, 0GB: the caller passes the totals postIncomeMix read.
 *
 * `samples` ([[time, total], ...], this run's, oldest first) is the history; the rate is over the last `windowMs` of it (at
 * least `minSpanMs` apart), else the average since the install. Returns { perSecond, samples } with the new sample added and
 * samples older than the window (and from before the install) dropped.
 * @param {{ samples?: number[][] | null, total: number, now: number, lastReset: number, windowMs?: number, minSpanMs?: number }} input
 */
export function earnedRate({ samples, total, now, lastReset, windowMs = 30 * 60_000, minSpanMs = 5 * 60_000 }) {
	const kept = (Array.isArray(samples) ? samples : [])
		.filter((sample) => Array.isArray(sample) && sample[0] >= lastReset && sample[0] < now && sample[0] >= now - windowMs && sample[1] <= total);
	const next = [...kept, [now, total]];
	const first = kept[0];
	if (first && now - first[0] >= minSpanMs) return { perSecond: (total - first[1]) / ((now - first[0]) / 1000), samples: next };
	const age = (now - lastReset) / 1000;
	return { perSecond: age > 0 ? total / age : 0, samples: next };
}
