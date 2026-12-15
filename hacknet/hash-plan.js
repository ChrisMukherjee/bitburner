// Design: docs/hacknet.md
// @ts-check
// Hacknet Server economics for hacknet/hash-manager.js: what a server or an upgrade makes, what it costs, and what each hash
// is worth where it can be spent. Pure functions on plain data, 0GB, so the tests run them outside the game.
// Every number is the game's own (src/Hacknet/data/Constants.ts, formulas/HacknetServers.ts, data/HashUpgradesMetadata.tsx and
// src/Constants.ts, identical in v3.0.0 and v3.0.2).
// Names stay clear of NS function names (the static RAM check charges by name): no "hashCost", "upgradeLevel" and the like.

/** Hacknet Server constants (HacknetServerConstants). */
export const SERVER = {
	hashesPerLevel: 0.001,
	baseCost: 50e3, ramBaseCost: 200e3, coreBaseCost: 1e6, cacheBaseCost: 10e6,
	purchaseMult: 3.2, levelMult: 1.1, ramMult: 1.4, coreMult: 1.55, cacheMult: 1.85,
	maxServers: 20, maxLevel: 300, maxRam: 8192, maxCores: 128, maxCache: 15,
};

/** A server's hash storage per cache level (HacknetServer.updateHashCapacity: 32 x 2^cache). */
export function cacheHashes(cache) {
	return 32 * Math.pow(2, cache);
}

/**
 * Hashes per second of a server before multipliers: calculateHashGainRate with mult 1. RAM that scripts use on the server
 * (ramUsed) takes its share of the rate away, so a full server makes nothing.
 */
export function hashShape(level, ramUsed, maxRam, cores) {
	if (!(maxRam > 0)) return 0;
	const free = Math.max(0, 1 - ramUsed / maxRam);
	return SERVER.hashesPerLevel * level * Math.pow(1.07, Math.log2(maxRam)) * (1 + (cores - 1) / 5) * free;
}

/**
 * @typedef {{ level: number, ram: number, cores: number }} CostMults  the player's hacknet_node_*_cost multipliers
 * @typedef {"level" | "ram" | "cores" | "cache"} StepKind
 */

/**
 * Money for one upgrade step (level +1, RAM x2, cores +1, cache +1) from `from`, as the game prices it (the
 * calculate*UpgradeCost formulas with one level and the player's cost multiplier; cache has none). Infinity past the cap.
 * @param {StepKind} kind @param {number} from @param {CostMults} mults
 */
export function stepPrice(kind, from, mults) {
	switch (kind) {
		case "level":
			return from + 1 > SERVER.maxLevel ? Infinity : 10 * SERVER.baseCost * Math.pow(SERVER.levelMult, from) * mults.level;
		case "ram":
			return from * 2 > SERVER.maxRam ? Infinity : from * SERVER.ramBaseCost * Math.pow(SERVER.ramMult, Math.round(Math.log2(from))) * mults.ram;
		case "cores":
			return from + 1 > SERVER.maxCores ? Infinity : SERVER.coreBaseCost * Math.pow(SERVER.coreMult, from - 1) * mults.cores;
		default:
			return from + 1 > SERVER.maxCache ? Infinity : SERVER.cacheBaseCost * Math.pow(SERVER.cacheMult, from - 1);
	}
}

/** Price of the next server when `owned` are owned (calculateServerCost(owned + 1, mult)). */
export function serverPrice(owned, purchaseMult) {
	return owned >= SERVER.maxServers ? Infinity : SERVER.baseCost * Math.pow(SERVER.purchaseMult, owned) * purchaseMult;
}

/**
 * @typedef {{ index: number, name: string, level: number, ram: number, ramUsed: number, cores: number, cache: number,
 *   production: number }} ServerStats  getNodeStats(index) of a Hacknet Server (production = hashes per second)
 */

/**
 * The production multiplier (player hacknet_node_money x the BitNode's HacknetNodeMoney), measured on the first server that
 * makes something: its real hashes per second over the shape's. `fallback` (from the multipliers, when known) otherwise.
 * @param {ServerStats[]} servers @param {number} fallback
 */
export function measuredMult(servers, fallback) {
	for (const server of servers) {
		const shape = hashShape(server.level, server.ramUsed, server.ram, server.cores);
		if (server.production > 0 && shape > 0) return server.production / shape;
	}
	return fallback;
}

/** The state of one step: what it raises and to what. */
function nextShape(shape, kind) {
	if (kind === "ram") return { ...shape, ram: shape.ram * 2 };
	if (kind === "level") return { ...shape, level: shape.level + 1 };
	return { ...shape, cores: shape.cores + 1 };
}

const GROWTH = /** @type {const} */ (["level", "ram", "cores"]);

/**
 * @typedef {{ label: string, kind: StepKind | "server", index: number, cost: number, spend: number, gain: number }} Option
 *   cost: what the option takes to be worth having (a new server with the upgrades that make it pay); spend: what buying
 *   it takes now; gain: extra hashes per second
 */

/**
 * Every growth step on the servers owned: level, RAM and cores, one step each, with their extra hashes per second at the
 * RAM the server's scripts use now.
 * @param {ServerStats[]} servers @param {number} mult @param {CostMults} mults @returns {Option[]}
 */
export function upgradeOptions(servers, mult, mults) {
	const options = [];
	for (const server of servers) {
		const shape = { level: server.level, ram: server.ram, cores: server.cores };
		const now = hashShape(shape.level, server.ramUsed, shape.ram, shape.cores);
		for (const kind of GROWTH) {
			const cost = stepPrice(kind, shape[kind], mults);
			if (!Number.isFinite(cost)) continue;
			const next = nextShape(shape, kind);
			const gain = mult * (hashShape(next.level, server.ramUsed, next.ram, next.cores) - now);
			if (gain > 0) options.push({ label: `${server.name} ${kind}`, kind, index: server.index, cost, spend: cost, gain });
		}
	}
	return options;
}

/**
 * The "new server" option. A bare server (level 1, 1GB, 1 core) makes 0.001 hashes a second, which pays for the first few
 * servers but not for the later ones (each costs 3.2 times the last). Its real value is the cheap upgrades it unlocks, so it is
 * priced as a package: the server plus its upgrades in best-payback order while they improve the package's overall payback
 * (the same idea as hacknet-manager.js's new node). Buying it buys only the server; the upgrades then win on their own.
 * @param {number} owned @param {number} mult @param {CostMults} mults @param {number} purchaseMult @returns {Option | null}
 */
export function newServerOption(owned, mult, mults, purchaseMult) {
	const spend = serverPrice(owned, purchaseMult);
	if (!Number.isFinite(spend) || !(mult > 0)) return null;
	let shape = { level: 1, ram: 1, cores: 1 };
	let cost = spend;
	let gain = mult * hashShape(1, 0, 1, 1);
	while (true) {
		let best = null;
		for (const kind of GROWTH) {
			const stepCost = stepPrice(kind, shape[kind], mults);
			if (!Number.isFinite(stepCost)) continue;
			const next = nextShape(shape, kind);
			const stepGain = mult * hashShape(next.level, 0, next.ram, next.cores) - gain;
			if (stepGain > 0 && (!best || stepCost / stepGain < best.ratio)) best = { next, stepCost, stepGain, ratio: stepCost / stepGain };
		}
		if (!best || best.ratio >= cost / gain) break;
		shape = best.next;
		cost += best.stepCost;
		gain += best.stepGain;
	}
	const extras = shape.level > 1 || shape.ram > 1 || shape.cores > 1 ? ` (+ upgrades to level ${shape.level}, ${shape.ram}GB, ${shape.cores} cores)` : "";
	return { label: `new server${extras}`, kind: "server", index: owned, cost, spend, gain };
}

/**
 * The growth purchase to make now: of the options whose payback (cost over its gain in money, at `hashValue` $ per hash) is
 * within `maxPaybackSeconds` and whose spend fits `budget`, the one with the shortest payback (as hacknet-manager.js does). Returns { choice, best } where
 * best is the shortest-payback option either way (for the idle message).
 * @param {Option[]} options @param {number} hashValue @param {number} maxPaybackSeconds @param {number} budget
 */
export function pickGrowth(options, hashValue, maxPaybackSeconds, budget) {
	const ranked = options
		.map((option) => ({ ...option, payback: option.cost / (option.gain * hashValue) }))
		.filter((option) => Number.isFinite(option.payback))
		.sort((first, second) => first.payback - second.payback);
	const best = ranked[0] ?? null;
	const choice = ranked.find((option) => option.payback <= maxPaybackSeconds && option.spend <= budget) ?? null;
	return { choice, best };
}

/**
 * The longest payback growth may have while the cash is under the spending stage's reserve. Buying something that costs c and
 * adds g money a second gets the cash back up to the reserve R sooner than waiting does exactly when c / g < (R - cash) / income,
 * so such a buy never delays the purchases the reserve is kept for (a fresh run would otherwise buy nothing until it had the
 * reserve, however fast a server pays). 0 when the cash is at the reserve (the stage's budget applies); with no income, any
 * buy that pays back at all gets there sooner.
 * @param {{ cash: number, reserve: number, incomePerSecond: number }} input
 */
export function reservePaybackLimit({ cash, reserve, incomePerSecond }) {
	if (!(cash < reserve)) return 0;
	return incomePerSecond > 0 ? (reserve - cash) / incomePerSecond : Infinity;
}

/**
 * Seconds left in this run, for the payback limit (servers and hash upgrades are lost at the next install). The median length
 * of the last five runs (data/reset-log.json) that lasted longer than this one has so far, less this run's age: runs that
 * ended sooner say nothing about one that is still going. With no such run (no history, or a run longer than any before),
 * as long again as it has had (the best guess for a run of unknown length). Never under `minMinutes`.
 * @param {{ elapsedMs: number, pastRunMinutes: number[], minMinutes: number }} input
 */
export function runHorizonSeconds({ elapsedMs, pastRunMinutes, minMinutes }) {
	const elapsed = Math.max(0, elapsedMs) / 1000;
	const longer = pastRunMinutes.filter((minutes) => Number.isFinite(minutes) && minutes > 0 && minutes * 60 > elapsed)
		.slice(-5).sort((a, b) => a - b);
	let remaining = elapsed;
	if (longer.length > 0) {
		const middle = Math.floor(longer.length / 2);
		const median = longer.length % 2 ? longer[middle] : (longer[middle - 1] + longer[middle]) / 2;
		remaining = median * 60 - elapsed;
	}
	return Math.max(remaining, minMinutes * 60);
}

// --- Spending hashes ---

/** @typedef {Parameters<NS["hacknet"]["spendHashes"]>[0]} UpgradeName  a hash upgrade's name, as spendHashes takes it */

/** Hash upgrade names (HashUpgradeEnum). */
export const UPGRADE = /** @type {const} */ ({
	money: "Sell for Money",
	corpFunds: "Sell for Corporation Funds",
	minSecurity: "Reduce Minimum Security",
	maxMoney: "Increase Maximum Money",
	study: "Improve Studying",
	gym: "Improve Gym Training",
	corpResearch: "Exchange for Corporation Research",
	bladeburnerRank: "Exchange for Bladeburner Rank",
	bladeburnerSkill: "Exchange for Bladeburner SP",
	contract: "Generate Coding Contract",
	companyFavor: "Company Favor",
});

/** What one purchase gives (HashUpgradesMetadata `value`) and how its price grows (`costPerLevel`; money has a flat 4). */
export const UPGRADE_DATA = {
	[UPGRADE.money]: { gives: 1e6, perLevel: 4 },
	[UPGRADE.corpFunds]: { gives: 1e9, perLevel: 100 },
	[UPGRADE.maxMoney]: { gives: 0.02, perLevel: 50 },
	[UPGRADE.study]: { gives: 0.2, perLevel: 50 },
	[UPGRADE.gym]: { gives: 0.2, perLevel: 50 },
	[UPGRADE.bladeburnerRank]: { gives: 100, perLevel: 250 },
	[UPGRADE.contract]: { gives: 1, perLevel: 25 },
};

/**
 * Coding contract money reward: CodingContractBaseMoneyGain ($75m) x difficulty x CodingContractMoney x rewardScaling / 3
 * (gainCodingContractReward), at the average difficulty of the 30 contract types (127 / 30).
 */
export const CONTRACT_MONEY = 75e6 * (127 / 30) / 3;

/**
 * Chance a generated contract pays money (getRandomReward picks one of four kinds; faction rewards fall back to money with no
 * faction that offers hacking work, company rep falls back to faction rep with no job). Rep rewards are counted as nothing,
 * so this never overvalues a contract. 0 where the BitNode pays no contract money (it then offers no money reward).
 * @param {{ hackingFactions: number, jobs: number, moneyMult: number }} input
 */
export function contractMoneyChance({ hackingFactions, jobs, moneyMult }) {
	if (!(moneyMult > 0)) return 0;
	if (hackingFactions > 0) return 1 / 4;
	return jobs > 0 ? 3 / 4 : 1;
}

/**
 * @typedef {{
 *   hashes: number, capacity: number, rate: number,
 *   prices: Record<string, number>,
 *   incomePerSecond: number,
 *   horizonSeconds: number,
 *   corp: boolean, bladeburner: { rankPerSecond: number } | null,
 *   training: { kind: "study" | "gym", seconds: number } | null,
 *   contracts: { solver: boolean, moneyChance: number, moneyMult: number },
 *   batcher: { target: string, incomePerTarget: number } | null,
 *   weights: Record<string, number>,
 * }} SpendInput
 *   prices         hashCost of each upgrade now (Infinity or missing: not offered)
 *   incomePerSecond the run's income ($/s, money plus hashes at the money rate): what a second of the route is worth here
 *   corp           a corporation exists (or nothing has said it doesn't yet)
 *   bladeburner    the route is Bladeburner and rank is being measured
 *   training       the player is studying or at the gym, and for how long this phase has been seen
 *   batcher        the batcher's main target and the income per target it makes
 *   weights        `hacknetHashes.weights`: how much each kind of value counts (1 = at face value, 0 = never buy it)
 * @typedef {{ upgrade: UpgradeName, target: string, price: number, value: number, perHash: number, why: string }} Sink
 */

/** Money per hash when sold (Sell for Money: $1m for 4 hashes, a flat price). */
export function moneyPerHash(prices) {
	const price = prices[UPGRADE.money];
	return Number.isFinite(price) && price > 0 ? UPGRADE_DATA[UPGRADE.money].gives / price : 1e6 / 4;
}

/**
 * Every hash upgrade worth buying now with its value in money ($ per purchase), from the run's live state. Sell for Money is
 * the floor every other upgrade is weighed against. Each value is what the upgrade gives in money, or the money a second of
 * the route earns (incomePerSecond) times the seconds it saves:
 *   corporation funds   $1b of corporation funds counted as $1b
 *   coding contract     its expected money reward (contractMoneyChance x CONTRACT_MONEY x the BitNode's contract money)
 *   max money           2% more on the batcher's main target: 2% of that target's income for the rest of the run
 *   Bladeburner rank    100 rank: the seconds the measured rank rate would take to earn it
 *   study / gym         20% more exp: the share of the phase it saves (0.2 / (current mult + 0.2)) of as long again as the
 *                       phase has lasted so far
 * Corporation research, Bladeburner skill points, company favor and minimum security have no money price the scripts can
 * measure yet, so they are not bought (docs/hacknet.md).
 * @param {SpendInput} input @returns {Sink[]}
 */
export function hashSinks(input) {
	const { prices, weights } = input;
	const weight = (key) => (Number.isFinite(weights?.[key]) ? weights[key] : 1);
	/** @type {Sink[]} */
	const sinks = [];
	/** @param {string} key @param {UpgradeName} upgrade @param {string} target @param {number} value @param {string} why */
	const add = (key, upgrade, target, value, why) => {
		const price = prices[upgrade];
		const worth = value * weight(key);
		if (!Number.isFinite(price) || !(price > 0) || !(worth > 0)) return;
		sinks.push({ upgrade, target, price, value: worth, perHash: worth / price, why });
	};
	add("money", UPGRADE.money, "", UPGRADE_DATA[UPGRADE.money].gives, "cash");
	if (input.corp) add("corpFunds", UPGRADE.corpFunds, "", UPGRADE_DATA[UPGRADE.corpFunds].gives, "corporation funds");
	if (input.contracts.solver) {
		const reward = input.contracts.moneyChance * CONTRACT_MONEY * input.contracts.moneyMult;
		add("contracts", UPGRADE.contract, "", reward, "expected contract reward");
	}
	if (input.batcher && input.batcher.incomePerTarget > 0) {
		const value = UPGRADE_DATA[UPGRADE.maxMoney].gives * input.batcher.incomePerTarget * input.horizonSeconds;
		add("maxMoney", UPGRADE.maxMoney, input.batcher.target, value, `2% of ${input.batcher.target}'s income for the rest of the run`);
	}
	const second = input.incomePerSecond;
	if (input.bladeburner && input.bladeburner.rankPerSecond > 0 && second > 0) {
		const seconds = UPGRADE_DATA[UPGRADE.bladeburnerRank].gives / input.bladeburner.rankPerSecond;
		add("bladeburnerRank", UPGRADE.bladeburnerRank, "", seconds * second, `${Math.round(seconds)}s of Bladeburner rank`);
	}
	if (input.training && input.training.seconds > 0 && second > 0) {
		const upgrade = input.training.kind === "study" ? UPGRADE.study : UPGRADE.gym;
		const price = prices[upgrade];
		if (Number.isFinite(price)) {
			const level = price / UPGRADE_DATA[upgrade].perLevel - 1; // price = perLevel x (level + 1)
			const now = 1 + UPGRADE_DATA[upgrade].gives * level;
			const saved = input.training.seconds * UPGRADE_DATA[upgrade].gives / (now + UPGRADE_DATA[upgrade].gives);
			add(input.training.kind, upgrade, "", saved * second, `${Math.round(saved)}s of ${input.training.kind === "study" ? "studying" : "gym training"}`);
		}
	}
	return sinks.sort((first, second) => second.perHash - first.perHash);
}

/**
 * What to do with the hashes now. The best upgrade that beats selling (perHash over the money rate) is bought when the
 * hashes cover it; otherwise its price is kept back while it fits the storage and the hash rate reaches it within the run.
 * One that needs more storage asks for a cache upgrade, worth it when the cache costs less than the upgrade's extra value
 * over selling. Everything above what is kept back is sold for money, in whole lots.
 * @param {SpendInput} input
 * @returns {{ buy: Sink | null, saveFor: Sink | null, keep: number, sellLots: number, needCache: number, cacheWorth: number }}
 *   needCache: hashes of storage the saved-for upgrade needs (0: none); cacheWorth: what more storage is worth then ($)
 */
export function planSpending(input) {
	const sinks = hashSinks(input);
	const floor = moneyPerHash(input.prices);
	const moneyPrice = input.prices[UPGRADE.money] ?? 4;
	const better = sinks.filter((sink) => sink.upgrade !== UPGRADE.money && sink.perHash > floor);
	let buy = null;
	let saveFor = null;
	let needCache = 0;
	let cacheWorth = 0;
	for (const sink of better) {
		if (sink.price <= input.hashes) { buy = sink; break; }
		const wait = input.rate > 0 ? (sink.price - input.hashes) / input.rate : Infinity;
		if (wait > input.horizonSeconds) continue; // can't be afforded before the run ends
		if (sink.price > input.capacity) {
			if (!needCache) { needCache = sink.price; cacheWorth = sink.value - sink.price * floor; }
			continue;
		}
		saveFor = sink;
		break;
	}
	const keep = buy ? 0 : Math.min(input.hashes, saveFor?.price ?? 0);
	const sellLots = buy ? 0 : Math.max(0, Math.floor((input.hashes - keep) / moneyPrice));
	return { buy, saveFor, keep, sellLots, needCache, cacheWorth };
}

/**
 * The server whose next cache level is cheapest, and its price, for when an upgrade needs more storage.
 * @param {ServerStats[]} servers
 */
export function cheapestCache(servers) {
	let best = null;
	for (const server of servers) {
		const price = stepPrice("cache", server.cache, { level: 1, ram: 1, cores: 1 });
		if (Number.isFinite(price) && (!best || price < best.price)) best = { index: server.index, name: server.name, price, adds: cacheHashes(server.cache + 1) - cacheHashes(server.cache) };
	}
	return best;
}

// --- Hacknet Server RAM for scripts ---

/**
 * Which hacknet servers keep their RAM from the other scripts (the batcher, share, the XP farm, startup's placements).
 * Scripts on a server cut its hashes by the share of RAM they use, so a GB is worth its server's hashes per GB at the money
 * rate. mode "auto" lends a server only when the rest of the network's scripts earn more per GB than that (script income
 * over their usable RAM, so idle RAM counts against them); true lends every server, false none.
 * @param {{ mode: boolean | "auto", scriptIncome: number, scriptRam: number, hashValue: number,
 *   servers: { name: string, ram: number, idleRate: number }[] }} input  idleRate: hashes per second with no scripts on it
 * @returns {string[]} the hostnames to keep
 */
export function keptHosts({ mode, scriptIncome, scriptRam, hashValue, servers }) {
	if (mode === true) return [];
	if (mode !== "auto") return servers.map((server) => server.name);
	const scriptPerGb = scriptRam > 0 ? Math.max(0, scriptIncome) / scriptRam : 0;
	return servers.filter((server) => server.ram > 0 && (server.idleRate * hashValue) / server.ram >= scriptPerGb).map((server) => server.name);
}
