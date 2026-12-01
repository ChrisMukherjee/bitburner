// Design: docs/aug-reset.md
// @ts-check
import { notify } from "/utils/notify.js";
import { loadConfig } from "/utils/config.js";
import { sleeveHoldsReset } from "/utils/sleeve-hold.js";
const RED_PILL = "The Red Pill";
const TAG = "[auto-reset]";
const CONFIG = {
	checkMinutes: 10,
	retryMinutes: 30, // after a reset that bought nothing (so didn't install), RESET advice is held this long
	afterReset: "startup.js", // run on home after the install
	planFile: "data/aug-plan.json",
	planner: "singularity/buy-augs.js",
	buyer: "singularity/workers/aug-buyer.js", // buys from the plan the planner just wrote
	stockTrader: "stocks/stock-trader.js", // sold out before buying (the reset wipes held shares)
	shareSeller: "corp/workers/sell-shares.js", // corporation shares sold for what the batch needs beyond cash and stocks
	installer: "singularity/install-augs.js",
};

/**
 * Decides when to reset. Every 10 minutes it runs buy-augs.js --plan (about 30GB, for a
 * moment), which works out what you could buy and applies the reset rule in buy-augs.js
 * (decideReset): the same rule `augs` (buy-augs --dry) prints, so the two always agree.
 * When the rule says reset, it stops every other script on home, buys with
 * workers/aug-buyer.js (from the plan just written), and installs with install-augs.js, which
 * first spends the leftover cash on home RAM and cores, then starts startup.js after the reset.
 *
 * The rule, in short: reset at the moment that gives the most augment value per hour of the
 * run, comparing now with forecasts up to 6 hours ahead; The Red Pill resets at once; and
 * around Daedalus it either keeps working for The Red Pill or resets for 150 favor so the
 * next run can buy its rep with money. Design: docs/aug-reset.md.
 *
 * Before buying it sells every stock position (stock-trader.js --liquidate): the reset
 * wipes held shares, so their value would otherwise be lost.
 * Then, when the plan counts corporation shares (buy-augs.js shareSale), it sells just enough of
 * them for the batch (corp/workers/sell-shares.js): the corporation keeps them across the install.
 *
 * It installs only when the buyer bought something, or when every augment the advice counted was
 * already bought (`queued` in the plan). Otherwise (the buyer was refused, e.g. it couldn't get
 * the NeuroFlux levels the plan counted) it restarts startup.js, since everything on home was
 * stopped, says why on the terminal, and holds RESET advice for 30 min (retryMinutes) so it
 * doesn't stop everything again on the next check.
 *
 * This script itself is small (about 4GB); the planner only fits when home has about 30GB
 * free, otherwise that check is skipped and logged. The buyer needs about 9GB.
 *
 *   run singularity/auto-reset.js               watch and reset when the rule says so
 *   run singularity/auto-reset.js --dry         only log what it would do
 *
 * It prints a terminal line and a toast when a new useful augment becomes affordable, and
 * when the advice switches to RESET (also with --dry). The RESET one comes once per stretch of
 * RESET advice: the plan remembers when it started (resetSince), so a restart doesn't repeat it.
 */
export async function main(ns) {
	ns.disableLog("ALL");
	const flags = ns.flags([["dry", false]]);

	let lastReason = "";
	let seen = null;          // augments already ready (bought or affordable); null until the first plan
	let holdUntil = 0;        // after a reset that bought nothing: no new attempt before this time
	while (true) {
		const askedAt = Date.now();
		const ran = await runAndWait(ns, CONFIG.planner, "--plan");
		const plan = ran ? readPlan(ns, askedAt) : null;
		if (!plan?.decision) {
			ns.print(`[auto-reset] couldn't plan: no room for ${CONFIG.planner} (${ns.format.ram(ns.getScriptRam(CONFIG.planner))}) or it failed; will try again`);
		} else {
			const summary = `${plan.queued.length} bought + ${plan.affordable.length} affordable ($${ns.format.number(plan.cost)})`;
			const line = `[auto-reset] ${plan.decision.reset ? "RESET" : "wait"}: ${summary}. ${plan.decision.reason}`;
			if (line !== lastReason) ns.print(line);
			lastReason = line;

			// Tell the player (toast only: nothing to act on) about new affordable augments and a switch to RESET.
			const ready = [...plan.queued, ...plan.affordable];
			const fresh = seen ? plan.affordable.filter((aug) => !seen.has(aug)) : [];
			if (fresh.length > 0) notify(ns, TAG, `New aug${fresh.length > 1 ? "s" : ""} affordable: ${fresh.join(", ")} (${ready.length} ready)`, "info");
			seen = new Set([...(seen ?? []), ...ready]);
			// resetSince is set by the planner when the advice first turned RESET this run, so only this check announces it.
			if (plan.decision.reset && plan.resetSince >= askedAt) notify(ns, TAG, `Reset advice is now RESET: ${plan.decision.reason}`, "success");
			// In BitNode 10, cash saved for a Covenant sleeve (utils/sleeve-hold.js) is not thrown away by an install, except the one
			// that brings The Red Pill: without it the BitNode can't end.
			const saving = plan.decision.reset && !ready.includes(RED_PILL) ? sleeveHoldsReset(ns, loadConfig(ns).sleeves?.hold, ns.getServerMoneyAvailable("home")) : "";
			if (saving) {
				ns.print(`[auto-reset] holding the reset: ${saving}`);
			} else if (plan.decision.reset) {
				if (flags.dry) {
					ns.print("[auto-reset] would reset now (--dry, not doing it)");
				} else if (Date.now() < holdUntil) {
					ns.print(`[auto-reset] holding the reset until ${new Date(holdUntil).toLocaleTimeString()}: the last attempt bought nothing`);
				} else {
					notify(ns, TAG, `Resetting: ${plan.decision.reason}`, "warning");
					if (await resetNow(ns, plan)) return;
					holdUntil = Date.now() + CONFIG.retryMinutes * 60_000;
				}
			}
		}
		await ns.sleep(CONFIG.checkMinutes * 60_000);
	}
}

/**
 * Frees home for the buyer, sells stocks (and the corporation shares the batch needs), buys, then installs (the install ends this script too).
 * Returns false when it didn't install; then startup.js is running again.
 */
export async function resetNow(ns, plan) {
	for (const proc of ns.ps("home")) {
		if (proc.pid !== ns.pid) ns.kill(proc.pid);
	}
	// A stock trader left running elsewhere would buy back in after the sell-off.
	for (const host of allServers(ns)) {
		for (const proc of ns.ps(host)) if (proc.filename === CONFIG.stockTrader) ns.kill(proc.pid);
	}
	if (ns.fileExists(CONFIG.stockTrader, "home") && !await runAndWait(ns, CONFIG.stockTrader, "--liquidate", "--no-buy-tix")) {
		notify(ns, TAG, `couldn't run ${CONFIG.stockTrader} --liquidate; any stock positions will be lost.`, "error", true);
	}
	// Corporation shares: the batch's cost beyond cash and stocks (buy-augs.js shareSale). They survive the install, so only
	// that much is sold.
	if (plan.shareSale > 0 && !await runAndWait(ns, CONFIG.shareSeller, String(Math.ceil(plan.shareSale)))) {
		notify(ns, TAG, `couldn't run ${CONFIG.shareSeller}; the augments that needed the share money won't be bought.`, "warning", true);
	}
	const buyStart = Date.now();
	if (!await runAndWait(ns, CONFIG.buyer)) return giveUp(ns, `couldn't run ${CONFIG.buyer} even on an empty home`);
	const why = notWorthInstalling(ns, plan, buyStart);
	if (why) return giveUp(ns, why);
	// --force: the check just ran. It spends what's left on home RAM and cores (then stock access and gang equipment, which an install keeps too), then installs.
	if (ns.exec(CONFIG.installer, "home", 1, "--force", CONFIG.afterReset) === 0) return giveUp(ns, `couldn't start ${CONFIG.installer}`);
	return true;
}

/**
 * Why installing now would be wrong, or "" when it's fine. The buyer records what it bought in the
 * plan (lastBuy). Installing needs something bought: this pass, or before it when the advice
 * counted nothing new (every augment it counted was already queued).
 */
function notWorthInstalling(ns, before, buyStart) {
	const after = readPlan(ns, 0);
	const lastBuy = after?.lastBuy;
	if (!lastBuy || lastBuy.at < buyStart) return `${CONFIG.buyer} didn't record a purchase pass (see its terminal lines)`;
	if (lastBuy.augs.length + lastBuy.neuroflux > 0) return "";
	const augs = before.decision.push ? (before.daedalusPush?.fill?.length ?? 0) : before.affordable.length;
	const neuroflux = before.decision.push ? 0 : before.decision.curve?.[0]?.neuroflux ?? 0;
	if (augs + neuroflux > 0) return `the advice counted ${augs} augment(s) and ${neuroflux} NeuroFlux level(s) to buy, but the buyer got none`;
	if (after.queued.length === 0) return "nothing is bought, so an install would do nothing";
	return "";
}

/** A reset that stopped short of installing: say why and start startup.js again (everything on home was stopped). */
function giveUp(ns, why) {
	notify(ns, TAG, `Not installing: ${why}. Restarting ${CONFIG.afterReset}; no new reset attempt for ${CONFIG.retryMinutes} min.`, "error", true);
	if (ns.exec(CONFIG.afterReset, "home", 1) === 0) notify(ns, TAG, `couldn't start ${CONFIG.afterReset}; run it by hand.`, "error", true);
	return false;
}

/** Every server reachable from home (purchased ones included). */
function allServers(ns) {
	const seen = new Set(["home"]);
	for (const host of seen) for (const next of ns.scan(host)) seen.add(next);
	return [...seen];
}

/** Runs a script on home and waits for it to finish. False if it couldn't start. */
async function runAndWait(ns, script, ...args) {
	const pid = ns.exec(script, "home", 1, ...args);
	if (pid === 0) return false;
	while (ns.isRunning(pid)) await ns.sleep(200);
	return true;
}

/** The plan written since askedAt, or null (a crashed planner leaves an old file behind). */
function readPlan(ns, askedAt) {
	try {
		const plan = JSON.parse(ns.read(CONFIG.planFile));
		return plan.checkedAt >= askedAt ? plan : null;
	} catch {
		return null;
	}
}
