// Design: docs/hacknet.md
// @ts-check
import { loadConfig } from "/utils/config.js";
import { createPolicyTracker, getBudget, formatMoney } from "/utils/spending.js";
import { readIncomeRate } from "/utils/income.js";
import { bitnodeMults } from "/utils/bitnode-mults.js";
import { getAllServers } from "/utils/get-all-servers.js";
import { hashServersFromInfo, postHacknet } from "/utils/hacknet.js";
import { corpApiFromInfo } from "/utils/corporation.js";
import { readBladeburner, bladeburnerState } from "/bladeburner/state.js";
import {
	UPGRADE, measuredMult, upgradeOptions, newServerOption, pickGrowth, reservePaybackLimit, runHorizonSeconds, planSpending, cheapestCache,
	contractMoneyChance, moneyPerHash, keptHosts, hashShape,
} from "/hacknet/hash-plan.js";

const SCRIPT = "hacknet/hash-manager.js";
const CONFIG = {
	loopMs: 10_000,
	maxPurchasesPerPass: 25, // safety valve; the budget normally ends a pass long before this
	maxSpendsPerPass: 50,
	retryMs: 10 * 60_000,    // an upgrade the game refused (no corporation, not in Bladeburner) is tried again after this
	playerWorkPort: 35,      // singularity/player-work.js: studyStarted/studyAnnounced, trainedBy/trainNeededAt
	targetStatsPort: 27,     // hack/workers/target-stats.js: the batcher's targets
	gymSeenMs: 3 * 60_000,   // player-work.js renews trainNeededAt every pass (a minute) while the gym is the training
	resetLog: "data/reset-log.json",
	solver: "contracts/solve-contracts.js",
};

/**
 * Hacknet Servers (BitNode 9, or Source-File 9): buys and upgrades servers by payback, and spends their hashes where they are
 * worth most. Started by startup.js instead of hacknet-manager.js when hacknet purchases are servers.
 *
 * Growth: every server's level, RAM and cores step and a new server (priced with the upgrades that make it pay, like the node
 * manager's new node) is ranked by payback in money, at the Sell for Money rate per hash. The shortest is bought when it pays
 * back within `paybackShare` of the time left in the run (servers are lost at the next install) and fits the hacknetBuying
 * stage's budget. Under the stage's reserve (a fresh run), a buy may still use the cash when it pays back sooner than income
 * would refill the reserve (hash-plan.js reservePaybackLimit).
 *
 * Hashes: each upgrade the run can use is valued in money (hash-plan.js hashSinks) and the best one that beats selling is
 * bought, or saved for; the rest is sold for money. More storage (cache) is bought when the upgrade being saved for needs it
 * and is worth more than the cache costs.
 *
 * RAM: scripts on a hacknet server cut its hashes by the share of RAM they use. Its post on port 50 says which servers keep
 * their RAM (`lendRam`: "auto" lends one only when the network's scripts earn more per GB than its hashes); the batcher,
 * share, the XP farm and startup.js leave those alone.
 *
 * Kill switch: hacknetHashes.enabled false in the config.
 *   run /hacknet/hash-manager.js
 */
/** @param {NS} ns */
export async function main(ns) {
	ns.disableLog("ALL");
	const info = ns.getResetInfo();
	const config = loadConfig(ns);
	const settings = config.hacknetHashes ?? {};
	if (settings.enabled === false) {
		ns.print("[hash] hacknetHashes.enabled is false: not managing hacknet servers.");
		return;
	}
	if (!hashServersFromInfo(info) || (ns.hacknet.numNodes() > 0 && !(ns.hacknet.getNodeStats(0).hashCapacity > 0))) {
		ns.print("[hash] hacknet purchases make money here, not hashes: hacknet/hacknet-manager.js handles them.");
		return;
	}
	const getPolicy = createPolicyTracker(config.hacknetBuying);
	const state = { refusedUntil: /** @type {Record<string, number>} */ ({}), phaseSince: /** @type {Record<string, number>} */ ({}), spent: /** @type {Record<string, number>} */ ({}), lastIdle: "" };
	while (true) {
		const lines = runPass(ns, info, settings, getPolicy(ns), state);
		await ns.sleep(CONFIG.loopMs);
		if (lines.idle && lines.idle !== state.lastIdle) ns.print(lines.idle);
		state.lastIdle = lines.idle;
	}
}

/**
 * One pass: hashes first (their cash then counts for growth), then growth, then the post.
 * @param {NS} ns
 */
function runPass(ns, info, settings, policy, state) {
	const player = ns.getPlayer();
	const servers = readServers(ns);
	const fallbackMult = player.mults.hacknet_node_money * bitnodeMults(ns).get("HacknetNodeMoney");
	const mult = measuredMult(servers, fallbackMult);
	const horizon = runHorizonSeconds({
		elapsedMs: Date.now() - info.lastAugReset, pastRunMinutes: pastRuns(ns), minMinutes: settings.minHorizonMinutes ?? 60,
	});
	const rate = servers.reduce((sum, server) => sum + server.production, 0);

	// --- Hashes ---
	const spendLog = spendHashesPass(ns, info, settings, state, player, servers, rate, horizon, policy);

	// --- Growth ---
	const costMults = {
		level: player.mults.hacknet_node_level_cost, ram: player.mults.hacknet_node_ram_cost, cores: player.mults.hacknet_node_core_cost,
	};
	const hashValue = moneyPerHash(readPrices(ns));
	const maxPayback = horizon * (settings.paybackShare ?? 0.5);
	let budget = getBudget(ns, policy);
	let bought = 0;
	let idle = "";
	while (bought < CONFIG.maxPurchasesPerPass) {
		const current = readServers(ns);
		const options = upgradeOptions(current, mult, costMults);
		const fresh = newServerOption(current.length, mult, costMults, player.mults.hacknet_node_purchase_cost);
		const price = ns.hacknet.getPurchaseNodeCost();
		if (fresh && Number.isFinite(price)) options.push({ ...fresh, spend: price, cost: fresh.cost - fresh.spend + price });
		let { choice, best } = pickGrowth(options, hashValue, maxPayback, budget);
		// Under the stage's reserve, a buy that gets the cash back to it sooner than waiting may still be made.
		const cash = ns.getPlayer().money;
		const income = readIncomeRate(ns).perSecond + current.reduce((sum, server) => sum + server.production, 0) * hashValue;
		const dipLimit = reservePaybackLimit({ cash, reserve: policy.reserve, incomePerSecond: income });
		let dipped = false;
		if (!choice && dipLimit > 0) {
			choice = pickGrowth(options, hashValue, Math.min(maxPayback, dipLimit), getBudget(ns, { ...policy, reserve: 0, maxFraction: 1 })).choice;
			dipped = choice !== null;
		}
		if (!choice) {
			const underReserve = dipLimit > 0
				? `; cash ${formatMoney(ns, cash)} is under the ${formatMoney(ns, policy.reserve)} reserve, which only buys that refill it sooner may use` +
				(Number.isFinite(dipLimit) ? ` (payback under ${ns.format.time(dipLimit * 1000)})` : "")
				: "";
			idle = !best ? "[hash] growth: everything is maxed." : best.payback > maxPayback
				? `[hash] growth idle: best is ${best.label}, payback ${ns.format.time(best.payback * 1000)} is over ${ns.format.time(maxPayback * 1000)} (${Math.round((settings.paybackShare ?? 0.5) * 100)}% of the run's ${ns.format.time(horizon * 1000)} left).`
				: `[hash] growth idle: best is ${best.label} at ${formatMoney(ns, best.spend)}, budget ${formatMoney(ns, Math.max(0, budget))} (stage "${policy.name}")${underReserve}.`;
			break;
		}
		if (!buyGrowth(ns, choice)) { idle = `[hash] purchase failed: ${choice.label}`; break; }
		budget -= choice.spend;
		bought++;
		ns.print(`[hash] bought ${choice.label} for ${formatMoney(ns, choice.spend)} (+${ns.format.number(choice.gain)} hashes/s, payback ${ns.format.time(choice.payback * 1000)})` +
			(dipped ? `, under the ${formatMoney(ns, policy.reserve)} reserve: it refills it sooner than waiting` : ""));
	}

	// --- RAM for scripts, and the post ---
	const after = readServers(ns);
	const keep = keptHosts({
		mode: settings.lendRam ?? "auto", ...scriptEarnings(ns, after), hashValue,
		servers: after.map((server) => ({ name: server.name, ram: server.ram, idleRate: mult * hashShape(server.level, 0, server.ram, server.cores) })),
	});
	const used = after.filter((server) => keep.includes(server.name) && server.ramUsed > 0);
	const totalRate = after.reduce((sum, server) => sum + server.production, 0);
	const lines = [
		`${after.length} servers, ${ns.format.number(totalRate)} hashes/s (~${formatMoney(ns, totalRate * hashValue)}/s), ` +
		`${ns.format.number(ns.hacknet.numHashes())}/${ns.format.number(ns.hacknet.hashCapacity())} hashes`,
		spendLog || "hashes: nothing to spend on yet",
		idle ? idle.replace(/^\[hash\] /, "") : `growth: bought ${bought} this pass`,
		`RAM kept from scripts on ${keep.length} of ${after.length} servers (lendRam ${JSON.stringify(settings.lendRam ?? "auto")})` +
		(used.length > 0 ? `; ${used.length} still run scripts (they move off as they end; \`startup --restart\` moves long ones)` : ""),
	];
	postHacknet(ns, { title: "Hacknet", script: SCRIPT, lines, keep });
	return { idle };
}

/** Stats of every server. @param {NS} ns */
function readServers(ns) {
	const servers = [];
	for (let index = 0; index < ns.hacknet.numNodes(); index++) {
		const stats = ns.hacknet.getNodeStats(index);
		servers.push({
			index, name: stats.name, level: stats.level, ram: stats.ram, ramUsed: stats.ramUsed ?? 0, cores: stats.cores,
			cache: stats.cache ?? 1, production: stats.production,
		});
	}
	return servers;
}

/** The current hash price of every upgrade the manager may buy. @param {NS} ns */
function readPrices(ns) {
	/** @type {Record<string, number>} */
	const prices = {};
	for (const name of ns.hacknet.getHashUpgrades()) prices[name] = ns.hacknet.hashCost(name);
	return prices;
}

/** Past runs' lengths in minutes (install-augs.js logs one per install). @param {NS} ns */
function pastRuns(ns) {
	try {
		const rows = JSON.parse(ns.read(CONFIG.resetLog) || "[]");
		return Array.isArray(rows) ? rows.map((row) => Number(row?.runMinutes)) : [];
	} catch {
		return [];
	}
}

/** @param {NS} ns */
function buyGrowth(ns, choice) {
	switch (choice.kind) {
		case "server": return ns.hacknet.purchaseNode() >= 0;
		case "level": return ns.hacknet.upgradeLevel(choice.index, 1);
		case "ram": return ns.hacknet.upgradeRam(choice.index, 1);
		default: return ns.hacknet.upgradeCore(choice.index, 1);
	}
}

/**
 * Script income per GB of the rest of the network, for lending hacknet RAM: the hacking income over the RAM scripts can use
 * on rooted servers that are not hacknet servers. Only measured when something earns (no income: nothing to lend for).
 * @param {NS} ns
 */
function scriptEarnings(ns, servers) {
	const scriptIncome = readIncomeRate(ns).perSecond;
	if (!(scriptIncome > 0)) return { scriptIncome: 0, scriptRam: 0 };
	const hacknet = new Set(servers.map((server) => server.name));
	let scriptRam = 0;
	for (const host of getAllServers(ns)) {
		if (!hacknet.has(host) && ns.hasRootAccess(host)) scriptRam += ns.getServerMaxRam(host);
	}
	return { scriptIncome, scriptRam };
}

/**
 * Spends the hashes (hash-plan.js planSpending): the best upgrade that beats selling while the hashes cover it, a cache level
 * when the one being saved for needs more storage, then the rest sold for money. Returns the status line.
 * @param {NS} ns
 */
function spendHashesPass(ns, info, settings, state, player, servers, rate, horizon, policy) {
	const now = Date.now();
	const refused = (upgrade) => (state.refusedUntil[upgrade] ?? 0) > now;
	const corp = corpApiFromInfo(info) && ns.corporation.hasCorporation() && !refused(UPGRADE.corpFunds);
	const bb = bladeburnerRank(ns, now);
	const training = trainingPhase(ns, info, state, now);
	const batcher = batcherTarget(ns);
	let plan = null;
	for (let count = 0; count < CONFIG.maxSpendsPerPass; count++) {
		const prices = readPrices(ns);
		const hashes = ns.hacknet.numHashes();
		const input = {
			hashes, capacity: ns.hacknet.hashCapacity(), rate, prices, horizonSeconds: horizon,
			incomePerSecond: readIncomeRate(ns).perSecond + rate * moneyPerHash(prices),
			corp, bladeburner: bb && !refused(UPGRADE.bladeburnerRank) ? bb : null, training,
			contracts: {
				solver: ns.isRunning(CONFIG.solver, "home"),
				moneyChance: contractMoneyChance({
					hackingFactions: player.factions.length, jobs: Object.keys(player.jobs ?? {}).length,
					moneyMult: bitnodeMults(ns).get("CodingContractMoney"),
				}),
				moneyMult: bitnodeMults(ns).get("CodingContractMoney"),
			},
			batcher, weights: settings.weights ?? {},
		};
		plan = planSpending(input);
		if (!plan.buy) break;
		if (ns.hacknet.spendHashes(plan.buy.upgrade, plan.buy.target, 1)) {
			state.spent[plan.buy.upgrade] = (state.spent[plan.buy.upgrade] ?? 0) + 1;
			ns.print(`[hash] ${plan.buy.upgrade}${plan.buy.target ? ` on ${plan.buy.target}` : ""} for ${ns.format.number(plan.buy.price)} hashes (worth ${formatMoney(ns, plan.buy.value)}: ${plan.buy.why})`);
		} else {
			state.refusedUntil[plan.buy.upgrade] = now + CONFIG.retryMs;
			ns.print(`[hash] the game refused ${plan.buy.upgrade}; trying again in ${ns.format.time(CONFIG.retryMs)}.`);
			if (plan.buy.upgrade === UPGRADE.corpFunds) break; // `corp` was read for this pass
		}
	}
	if (!plan) return "";
	if (plan.needCache > 0) {
		const cache = cheapestCache(servers);
		if (cache && cache.price <= Math.min(plan.cacheWorth, getBudget(ns, policy)) && ns.hacknet.upgradeCache(cache.index, 1)) {
			ns.print(`[hash] cache on ${cache.name} for ${formatMoney(ns, cache.price)}: storage for ${ns.format.number(plan.needCache)} hashes is worth ${formatMoney(ns, plan.cacheWorth)}`);
		}
	}
	if (plan.sellLots > 0 && ns.hacknet.spendHashes(UPGRADE.money, "", plan.sellLots)) state.spent[UPGRADE.money] = (state.spent[UPGRADE.money] ?? 0) + plan.sellLots;
	const totals = Object.entries(state.spent).map(([upgrade, count]) => `${upgrade} x${count}`).join(", ");
	const saving = plan.saveFor ? `saving for ${plan.saveFor.upgrade} (${ns.format.number(plan.saveFor.price)} hashes, ${plan.saveFor.why}); ` : "";
	return `hashes: ${saving}${totals ? `spent on ${totals}` : "nothing spent yet"}`;
}

/** Bladeburner rank per second while bb-manage.js has the division running, from bb-pass.js's rank samples. @param {NS} ns */
function bladeburnerRank(ns, now) {
	if (bladeburnerState(ns) !== "run") return null;
	const samples = readBladeburner(ns).rank;
	if (!Array.isArray(samples) || samples.length < 2) return null;
	const first = samples[0];
	const last = samples[samples.length - 1];
	const seconds = (last.t - first.t) / 1000;
	if (!(seconds >= 300) || now - last.t > 10 * 60_000) return null; // a few minutes of samples, and recent ones
	const rankPerSecond = (last.rank - first.rank) / seconds;
	return rankPerSecond > 0 ? { rankPerSecond } : null;
}

/**
 * Whether player-work.js has the player studying or at the gym (port 35), and for how long this manager has seen it so: the
 * phase's length so far, the best guess for how much of it is left. @param {NS} ns
 */
function trainingPhase(ns, info, state, now) {
	let work = null;
	try {
		work = JSON.parse(String(ns.peek(CONFIG.playerWorkPort)));
	} catch { /* nothing posted */ }
	/** @type {"study" | "gym" | null} */
	let kind = null;
	if (work && typeof work === "object" && (work.resetAt === undefined || work.resetAt === info.lastAugReset)) {
		if (work.studyStarted && !work.studyAnnounced) kind = "study";
		else if (work.trainedBy === "gym" && now - (work.trainNeededAt ?? 0) < CONFIG.gymSeenMs) kind = "gym";
	}
	for (const key of ["study", "gym"]) if (key !== kind) delete state.phaseSince[key];
	if (!kind) return null;
	state.phaseSince[kind] ??= now;
	return { kind, seconds: (now - state.phaseSince[kind]) / 1000 };
}

/** The batcher's main target and its share of the batcher's income, while the batcher is earning. @param {NS} ns */
function batcherTarget(ns) {
	const income = readIncomeRate(ns);
	if (income.source !== "batcher" || !(income.perSecond > 0)) return null;
	let stats = null;
	try {
		const raw = ns.peek(CONFIG.targetStatsPort);
		stats = typeof raw === "string" ? JSON.parse(raw) : raw;
	} catch { /* nothing posted */ }
	const targets = Object.keys(stats?.targets ?? {});
	if (targets.length === 0 || Date.now() - (stats.time ?? 0) > 5 * 60_000) return null;
	return { target: targets[0], incomePerTarget: income.perSecond / targets.length };
}

