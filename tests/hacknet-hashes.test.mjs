// Hacknet Servers (BitNode 9, Source-File 9): hacknet/hash-plan.js (server economics and what each hash is worth),
// utils/hacknet.js (capability check and the RAM the hash manager keeps), and hacknet/hash-manager.js on a fake hacknet that
// follows the game's rules (src/Hacknet in bitburner-src v3.0.0-v3.0.2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import {
	SERVER, cacheHashes, hashShape, stepPrice, serverPrice, measuredMult, upgradeOptions, newServerOption, pickGrowth, reservePaybackLimit,
	runHorizonSeconds, UPGRADE, CONTRACT_MONEY, contractMoneyChance, hashSinks, planSpending, moneyPerHash, cheapestCache, keptHosts,
} from "/hacknet/hash-plan.js";
import { HACKNET_PORT, hashServersFromInfo, keptHacknetHosts, readHacknet } from "/utils/hacknet.js";
import { buildRamPool } from "/utils/ram-pool.js";
import { nodeManagerReady, hashManagerReady } from "/hacknet/ready.js";
import { SCRIPTS } from "/startup.js";
import { DEFAULTS } from "/config.js";
import { main as hashManager } from "/hacknet/hash-manager.js";
import { main as cashOut } from "/hacknet/workers/cash-out.js";

const NO_MULTS = { level: 1, ram: 1, cores: 1 };

// --- The game's formulas, written out as bitburner-src has them, to check hash-plan.js against ---

function gameHashGainRate(level, ramUsed, maxRam, cores, mult) {
	const baseGain = 0.001 * level;
	const ramMultiplier = Math.pow(1.07, Math.log2(maxRam));
	const coreMultiplier = 1 + (cores - 1) / 5;
	const ramRatio = 1 - ramUsed / maxRam;
	return baseGain * ramMultiplier * coreMultiplier * ramRatio * mult;
}
function gameLevelCost(startingLevel, extraLevels, costMult) {
	if (startingLevel + extraLevels > 300) return Infinity;
	let total = 0;
	for (let i = 0; i < extraLevels; i++) total += Math.pow(1.1, startingLevel + i);
	return 10 * 50e3 * total * costMult;
}
function gameRamCost(startingRam, extraLevels, costMult) {
	if (startingRam * Math.pow(2, extraLevels) > 8192) return Infinity;
	let total = 0;
	let upgrades = Math.round(Math.log2(startingRam));
	let ram = startingRam;
	for (let i = 0; i < extraLevels; i++) { total += ram * 200e3 * Math.pow(1.4, upgrades); ram *= 2; upgrades++; }
	return total * costMult;
}
function gameCoreCost(startingCores, extraLevels, costMult) {
	if (startingCores + extraLevels > 128) return Infinity;
	let total = 0;
	for (let i = 0; i < extraLevels; i++) total += Math.pow(1.55, startingCores - 1 + i);
	return total * 1e6 * costMult;
}
function gameCacheCost(startingCache, extraLevels) {
	if (startingCache + extraLevels > 15) return Infinity;
	let total = 0;
	for (let i = 0; i < extraLevels; i++) total += Math.pow(1.85, startingCache - 1 + i);
	return total * 10e6;
}
/** HashUpgrade.getCost: costPerLevel x (level + 1) for one, or the flat cost (Sell for Money: 4). */
const COST_PER_LEVEL = {
	[UPGRADE.money]: null, [UPGRADE.corpFunds]: 100, [UPGRADE.minSecurity]: 50, [UPGRADE.maxMoney]: 50, [UPGRADE.study]: 50,
	[UPGRADE.gym]: 50, [UPGRADE.corpResearch]: 200, [UPGRADE.bladeburnerRank]: 250, [UPGRADE.bladeburnerSkill]: 250,
	[UPGRADE.contract]: 25, [UPGRADE.companyFavor]: 200,
};
function gameHashCost(name, level, count = 1) {
	if (COST_PER_LEVEL[name] === null) return 4 * count;
	return COST_PER_LEVEL[name] * 0.5 * count * (count + 2 * level + 1);
}

test("game: hashShape is calculateHashGainRate with mult 1, and scripts' RAM takes its share of the rate", () => {
	for (const [level, used, ram, cores] of [[1, 0, 1, 1], [37, 0, 64, 5], [300, 2048, 8192, 128], [10, 4, 8, 2]]) {
		assert.ok(Math.abs(hashShape(level, used, ram, cores) - gameHashGainRate(level, used, ram, cores, 1)) < 1e-12, `level ${level}, ${used}/${ram}GB, ${cores} cores`);
	}
	assert.equal(hashShape(50, 64, 64, 4), 0, "a server whose RAM scripts fill makes no hashes");
});

test("game: stepPrice is the game's one-step upgrade cost, with the player's cost multiplier (none on cache), Infinity past the caps", () => {
	const mults = { level: 0.8, ram: 0.7, cores: 0.9 };
	for (const level of [1, 2, 50, 299]) assert.ok(Math.abs(stepPrice("level", level, mults) / gameLevelCost(level, 1, 0.8) - 1) < 1e-12);
	for (const ram of [1, 2, 64, 4096]) assert.ok(Math.abs(stepPrice("ram", ram, mults) / gameRamCost(ram, 1, 0.7) - 1) < 1e-12);
	for (const cores of [1, 2, 40, 127]) assert.ok(Math.abs(stepPrice("cores", cores, mults) / gameCoreCost(cores, 1, 0.9) - 1) < 1e-12);
	for (const cache of [1, 2, 14]) assert.ok(Math.abs(stepPrice("cache", cache, mults) / gameCacheCost(cache, 1) - 1) < 1e-12);
	assert.equal(stepPrice("level", SERVER.maxLevel, mults), Infinity);
	assert.equal(stepPrice("ram", SERVER.maxRam, mults), Infinity);
	assert.equal(stepPrice("cores", SERVER.maxCores, mults), Infinity);
	assert.equal(stepPrice("cache", SERVER.maxCache, mults), Infinity);
});

test("game: the n-th server costs 50k x 3.2^(n-1) x the purchase multiplier, none past 20; storage is 32 x 2^cache per server", () => {
	assert.equal(serverPrice(0, 1), 50e3);
	assert.ok(Math.abs(serverPrice(5, 0.5) - 50e3 * Math.pow(3.2, 5) * 0.5) < 1e-6);
	assert.equal(serverPrice(SERVER.maxServers, 1), Infinity);
	assert.equal(cacheHashes(1), 64);
	assert.equal(cacheHashes(15), 32 * 2 ** 15);
});

test("measuredMult reads the production multiplier off a real server, ignoring ones that make nothing", () => {
	const mult = 1.7;
	const servers = [
		{ index: 0, name: "hacknet-server-0", level: 9, ram: 8, ramUsed: 8, cores: 2, cache: 1, production: 0 },
		{ index: 1, name: "hacknet-server-1", level: 20, ram: 16, ramUsed: 4, cores: 3, cache: 1, production: gameHashGainRate(20, 4, 16, 3, mult) },
	];
	assert.ok(Math.abs(measuredMult(servers, 1) - mult) < 1e-9, "a full server says nothing; the next one gives the multiplier");
	assert.equal(measuredMult([], 0.5), 0.5, "no server: the multipliers' value");
});

test("upgradeOptions prices each step by the game and gains by the formula at the server's current script RAM", () => {
	const server = { index: 0, name: "hacknet-server-0", level: 10, ram: 4, ramUsed: 1, cores: 1, cache: 1, production: 0 };
	const options = upgradeOptions([server], 2, NO_MULTS);
	const ram = options.find((option) => option.kind === "ram");
	assert.equal(ram.cost, gameRamCost(4, 1, 1));
	assert.ok(Math.abs(ram.gain - (gameHashGainRate(10, 1, 8, 1, 2) - gameHashGainRate(10, 1, 4, 1, 2))) < 1e-12,
		"doubling RAM also halves the share the scripts' 1GB takes");
	assert.deepEqual(options.map((option) => option.kind).sort(), ["cores", "level", "ram"]);
});

test("a new server is priced with the upgrades that make it pay, so a late, expensive server still competes", () => {
	const first = newServerOption(0, 1, NO_MULTS, 1);
	assert.equal(first.spend, 50e3);
	const late = newServerOption(8, 1, NO_MULTS, 1);
	assert.equal(late.spend, serverPrice(8, 1), "buying it spends the server's price only");
	assert.ok(late.cost > late.spend, "the package adds upgrades");
	assert.ok(late.cost / late.gain < late.spend / gameHashGainRate(1, 0, 1, 1, 1), "...because they make its payback shorter than a bare server's");
	assert.equal(newServerOption(SERVER.maxServers, 1, NO_MULTS, 1), null, "no server past the game's limit");
	assert.equal(first.label, "new server", "the first server pays as it is");
	assert.match(late.label, /^new server \(\+ upgrades to level \d+, \d+GB, \d+ cores\)$/, "the label says what the package assumes");
});

test("the new-server package takes the best-paying step each time, so it beats a package of any one kind of upgrade", () => {
	const late = newServerOption(8, 1, NO_MULTS, 1);
	for (const kind of ["level", "ram", "cores"]) {
		// the best package that only raises `kind`: add steps while they improve the payback
		let shape = { level: 1, ram: 1, cores: 1 };
		let cost = late.spend;
		let gain = gameHashGainRate(1, 0, 1, 1, 1);
		while (true) {
			const next = { ...shape, [kind]: kind === "ram" ? shape.ram * 2 : shape[kind] + 1 };
			const stepCost = kind === "level" ? gameLevelCost(shape.level, 1, 1) : kind === "ram" ? gameRamCost(shape.ram, 1, 1) : gameCoreCost(shape.cores, 1, 1);
			const stepGain = gameHashGainRate(next.level, 0, next.ram, next.cores, 1) - gain;
			if (!Number.isFinite(stepCost) || (cost + stepCost) / (gain + stepGain) >= cost / gain) break;
			shape = next; cost += stepCost; gain += stepGain;
		}
		assert.ok(late.cost / late.gain <= cost / gain + 1e-9, `${kind} only: ${cost / gain}s against the package's ${late.cost / late.gain}s`);
	}
});

test("pickGrowth buys the shortest payback that fits the budget and the payback limit; nothing over the limit", () => {
	const options = [
		{ label: "a", kind: "level", index: 0, cost: 100, spend: 100, gain: 1 },
		{ label: "b", kind: "ram", index: 0, cost: 1000, spend: 1000, gain: 20 },
		{ label: "c", kind: "cores", index: 0, cost: 10, spend: 10, gain: 0.001 },
	];
	assert.equal(pickGrowth(options, 1, 1e9, 1e9).choice.label, "b", "b pays back in 50s, a in 100s");
	assert.equal(pickGrowth(options, 1, 1e9, 500).choice.label, "a", "b doesn't fit the budget");
	const none = pickGrowth(options, 1, 40, 1e9);
	assert.equal(none.choice, null, "nothing pays back within 40s");
	assert.equal(none.best.label, "b", "the best is still reported for the idle message");
	assert.equal(pickGrowth(options, 2, 40, 1e9).choice.label, "b", "hashes worth twice as much halve every payback");
});

test("the run's time left is the median of recent runs that lasted longer, less this run's age; as long again as it has run when none did; never under the floor", () => {
	const minutes = (ms) => ms / 60_000;
	assert.equal(runHorizonSeconds({ elapsedMs: 30 * 60_000, pastRunMinutes: [100, 120, 500], minMinutes: 10 }), 90 * 60, "median 120 less 30");
	assert.equal(runHorizonSeconds({ elapsedMs: 40 * 60_000, pastRunMinutes: [], minMinutes: 10 }), 40 * 60, "no history: as long again");
	assert.equal(runHorizonSeconds({ elapsedMs: 200 * 60_000, pastRunMinutes: [60, 60], minMinutes: 30 }), 200 * 60,
		"longer than every past run: as long again, as with no history");
	assert.equal(runHorizonSeconds({ elapsedMs: 90 * 60_000, pastRunMinutes: [60, 60, 60, 300, 500], minMinutes: 30 }), (400 - 90) * 60,
		"only the runs that outlasted this one count (300 and 500, median 400)");
	assert.equal(runHorizonSeconds({ elapsedMs: 0, pastRunMinutes: [10, 20, 30, 40, 50, 1000], minMinutes: 0 }), 40 * 60,
		"only the last five runs count (20-1000, median 40)");
	assert.equal(runHorizonSeconds({ elapsedMs: 0, pastRunMinutes: [NaN, -5, 0, 90], minMinutes: 0 }), 90 * 60,
		"unreadable or empty rows of the reset log are skipped");
	assert.equal(minutes(runHorizonSeconds({ elapsedMs: 0, pastRunMinutes: [Infinity, 60], minMinutes: 0 }) * 1000), 60);
});

test("regression: a run that outlasts the usual length keeps growing the hacknet (before, time left fell to the 60-minute floor and growth stopped at a 30-minute payback)", () => {
	// seen in game: 7 hours into a run whose past runs were shorter, "payback 30 minutes 6 seconds is over 30 minutes"
	const horizon = runHorizonSeconds({ elapsedMs: 7 * 3600_000, pastRunMinutes: [90, 120, 150], minMinutes: 60 });
	assert.ok(horizon * 0.5 > 31 * 60, `half the time left (${horizon / 60} minutes) allows a 31-minute payback`);
});

test("game: a generated contract pays money one time in four, or always when no faction or job can take the rep, and never where contracts pay no money", () => {
	assert.equal(contractMoneyChance({ hackingFactions: 3, jobs: 1, moneyMult: 1 }), 1 / 4);
	assert.equal(contractMoneyChance({ hackingFactions: 0, jobs: 0, moneyMult: 1 }), 1, "faction and company rewards fall back to money");
	assert.equal(contractMoneyChance({ hackingFactions: 0, jobs: 2, moneyMult: 1 }), 3 / 4, "the company reward goes to the job");
	assert.equal(contractMoneyChance({ hackingFactions: 0, jobs: 0, moneyMult: 0 }), 0, "BitNode 8 offers no money reward");
	assert.ok(Math.abs(CONTRACT_MONEY - 75e6 * (127 / 30) / 3) < 1e-6);
});

/** A spending input with everything off but selling; `over` replaces fields. */
function spendInput(over = {}) {
	const prices = {};
	for (const name of Object.values(UPGRADE)) prices[name] = gameHashCost(name, 0);
	return {
		hashes: 0, capacity: 1024, rate: 1, prices, incomePerSecond: 1e6, horizonSeconds: 3600, corp: false, bladeburner: null,
		training: null, contracts: { solver: false, moneyChance: 0, moneyMult: 1 }, batcher: null, weights: {}, ...over,
		...(over.prices ? { prices: { ...prices, ...over.prices } } : {}),
	};
}

test("with nothing better to buy, every whole lot of 4 hashes is sold for $1m", () => {
	const plan = planSpending(spendInput({ hashes: 103 }));
	assert.equal(plan.buy, null);
	assert.equal(plan.keep, 0);
	assert.equal(plan.sellLots, 25, "103 hashes make 25 lots of 4");
	assert.equal(moneyPerHash(spendInput().prices), 250e3);
	assert.equal(moneyPerHash({}), 250e3, "no price read: the game's $1m for 4 hashes");
	assert.equal(moneyPerHash({ [UPGRADE.money]: 0 }), 250e3, "a nonsense price of 0 doesn't make hashes priceless");
});

test("corporation funds are bought while $1b for their price beats selling, and only with a corporation", () => {
	assert.equal(planSpending(spendInput({ hashes: 150, corp: true })).buy?.upgrade, UPGRADE.corpFunds, "100 hashes for $1b against $25m sold");
	assert.equal(planSpending(spendInput({ hashes: 150, corp: false })).buy, null, "no corporation, nothing to fund");
	const level = 39; // price 100 x 40 = 4,000 hashes: $1b / 4,000 = $250k a hash, no better than selling
	const plan = planSpending(spendInput({ hashes: 5000, capacity: 1e5, corp: true, prices: { [UPGRADE.corpFunds]: gameHashCost(UPGRADE.corpFunds, level) } }));
	assert.equal(plan.buy, null, "at the money rate it is not bought");
	assert.equal(plan.sellLots, 1250);
	assert.equal(planSpending(spendInput({ hashes: 150, corp: true, weights: { corpFunds: 0 } })).buy, null, "weight 0 turns it off");
});

test("an upgrade that beats selling but costs more than the hashes is saved for: its price kept back, the rest sold", () => {
	const plan = planSpending(spendInput({ hashes: 260, rate: 1, corp: true, prices: { [UPGRADE.corpFunds]: 300 } }));
	assert.equal(plan.buy, null);
	assert.equal(plan.saveFor?.upgrade, UPGRADE.corpFunds);
	assert.equal(plan.keep, 260, "all 260 hashes go toward the 300");
	assert.equal(plan.sellLots, 0);
	const over = planSpending(spendInput({ hashes: 260, rate: 0.001, horizonSeconds: 3600, corp: true, prices: { [UPGRADE.corpFunds]: 300 } }));
	assert.equal(over.saveFor, null, "40 more hashes at 0.001/s take 11 hours, past the run's hour: sold instead");
	assert.equal(over.sellLots, 65);
});

test("an upgrade the storage can't hold asks for more cache, worth its extra value over selling", () => {
	const plan = planSpending(spendInput({ hashes: 60, capacity: 64, rate: 1, corp: true, prices: { [UPGRADE.corpFunds]: 200 } }));
	assert.equal(plan.needCache, 200);
	assert.equal(plan.cacheWorth, 1e9 - 200 * 250e3, "$1b less the $50m the 200 hashes would sell for");
	assert.equal(plan.sellLots, 15, "meanwhile the hashes are sold");
	const servers = [
		{ index: 0, name: "hacknet-server-0", cache: 3 }, { index: 1, name: "hacknet-server-1", cache: 1 },
	];
	const cache = cheapestCache(/** @type {any} */ (servers));
	assert.equal(cache.name, "hacknet-server-1");
	assert.equal(cheapestCache(/** @type {any} */ ([{ index: 0, name: "full", cache: SERVER.maxCache }, servers[0]])).name, "hacknet-server-0",
		"a server at the cache cap is skipped");
	assert.equal(cache.price, gameCacheCost(1, 1));
	assert.equal(cache.adds, cacheHashes(2) - cacheHashes(1));
});

test("a coding contract is bought while its expected money reward beats selling its price, and only with the solver running", () => {
	const contracts = { solver: true, moneyChance: 1, moneyMult: 1 };
	assert.equal(planSpending(spendInput({ hashes: 30, contracts })).buy?.upgrade, UPGRADE.contract, `25 hashes ($6.25m sold) for ~$${Math.round(CONTRACT_MONEY / 1e6)}m`);
	assert.equal(planSpending(spendInput({ hashes: 30, contracts: { ...contracts, solver: false } })).buy, null, "nobody would solve it");
	const levels = Math.floor(CONTRACT_MONEY / (25 * 250e3)); // the level where the price ($6.25m x (level + 1)) passes the reward
	const late = spendInput({ hashes: 1e5, capacity: 1e6, contracts, prices: { [UPGRADE.contract]: gameHashCost(UPGRADE.contract, levels) } });
	assert.equal(planSpending(late).buy, null, `at level ${levels} the reward no longer beats selling`);
});

test("study and gym upgrades are worth the share of the phase they save, measured from how long it has lasted, at the run's income", () => {
	const at = (seconds, over = {}) => hashSinks(spendInput({ training: { kind: "gym", seconds }, ...over })).find((sink) => sink.upgrade === UPGRADE.gym);
	assert.equal(at(0), undefined, "a phase that just started has saved nothing yet");
	const tenMinutes = at(600);
	assert.ok(Math.abs(tenMinutes.value - 600 * (0.2 / 1.2) * 1e6) < 1e-3, "20% more on a mult of 1 saves 1/6 of the time, at $1m/s");
	const second = at(600, { prices: { [UPGRADE.gym]: gameHashCost(UPGRADE.gym, 5) } });
	assert.ok(Math.abs(second.value - 600 * (0.2 / 2.2) * 1e6) < 1e-3, "at level 5 (mult 2) each level saves less");
	const study = hashSinks(spendInput({ training: { kind: "study", seconds: 600 } })).find((sink) => sink.upgrade === UPGRADE.study);
	assert.ok(study, "studying buys the study upgrade");
	assert.equal(hashSinks(spendInput({ training: { kind: "study", seconds: 600 } })).some((sink) => sink.upgrade === UPGRADE.gym), false);
});

test("Bladeburner rank is worth the seconds the measured rank rate takes to earn 100, and max money 2% of the target's income for the run", () => {
	const rank = hashSinks(spendInput({ bladeburner: { rankPerSecond: 0.1 } })).find((sink) => sink.upgrade === UPGRADE.bladeburnerRank);
	assert.equal(rank.value, 1000 * 1e6, "100 rank at 0.1/s is 1,000s of $1m/s");
	const money = hashSinks(spendInput({ batcher: { target: "phantasy", incomePerTarget: 5e5 }, horizonSeconds: 7200 }))
		.find((sink) => sink.upgrade === UPGRADE.maxMoney);
	assert.equal(money.target, "phantasy");
	assert.equal(money.value, 0.02 * 5e5 * 7200);
	const none = hashSinks(spendInput());
	assert.deepEqual(none.map((sink) => sink.upgrade), [UPGRADE.money], "nothing measured, only selling");
});

test("hacknet RAM: kept when its hashes earn more per GB than the network's scripts, all kept or all lent when set", () => {
	const servers = [{ name: "h0", ram: 64, idleRate: 0.064 }, { name: "h1", ram: 1024, idleRate: 0.01 }];
	// h0: 0.064 x $250k / 64GB = $250/GB/s; h1: 0.01 x 250k / 1024 = $2.4/GB/s
	assert.deepEqual(keptHosts({ mode: "auto", scriptIncome: 1e5, scriptRam: 1000, hashValue: 250e3, servers }), ["h0"], "scripts earn $100/GB/s");
	assert.deepEqual(keptHosts({ mode: "auto", scriptIncome: 0, scriptRam: 1000, hashValue: 250e3, servers }), ["h0", "h1"], "no script income: keep all");
	assert.deepEqual(keptHosts({ mode: true, scriptIncome: 0, scriptRam: 0, hashValue: 250e3, servers }), []);
	assert.deepEqual(keptHosts({ mode: false, scriptIncome: 1e12, scriptRam: 1, hashValue: 250e3, servers }), ["h0", "h1"]);
});

test("game: hacknet purchases are servers in BitNode 9 or with any level of Source-File 9, unless the advanced options disable them", () => {
	assert.equal(hashServersFromInfo({ currentNode: 9, ownedSF: new Map() }), true);
	assert.equal(hashServersFromInfo({ currentNode: 1, ownedSF: new Map([[9, 1]]) }), true);
	assert.equal(hashServersFromInfo({ currentNode: 3, ownedSF: new Map([[1, 3]]) }), false);
	assert.equal(hashServersFromInfo({ currentNode: 9, ownedSF: new Map(), bitNodeOptions: { disableHacknetServer: true } }), false);
});

test("startup runs exactly one hacknet manager: the node manager without hacknet servers, the hash manager with them", () => {
	const info = (currentNode) => fakeNs({ overrides: { getResetInfo: () => ({ currentNode, ownedSF: new Map(), lastAugReset: 0 }) } });
	assert.equal(nodeManagerReady(info(1)), true);
	assert.equal(hashManagerReady(info(1), DEFAULTS), false);
	assert.equal(nodeManagerReady(info(9)), false);
	assert.equal(hashManagerReady(info(9), DEFAULTS), true);
	assert.equal(hashManagerReady(info(9), { ...DEFAULTS, hacknetHashes: { enabled: false } }), false, "the kill switch");
	const entry = SCRIPTS.find((item) => item.script === "hacknet/hash-manager.js");
	assert.equal(entry.stage, "start", "in BitNode 9 hacknet is the income, so it starts with the run");
	assert.equal(SCRIPTS.find((item) => item.script === "hacknet/hacknet-manager.js").ready, nodeManagerReady);
});

test("regression: the batcher, share and the XP farm leave alone the hacknet servers the hash manager keeps (scripts there cost their hashes)", () => {
	const now = Date.now();
	const ns = fakeNs({
		ports: { [HACKNET_PORT]: { time: now, keep: ["hacknet-server-0"] } },
		overrides: {
			hasRootAccess: () => true,
			getServerMaxRam: (host) => (host === "home" ? 64 : 128),
			getServerUsedRam: () => 0,
		},
	});
	const { ramPool, totalRam } = buildRamPool(ns, ["home", "n00dles", "hacknet-server-0", "hacknet-server-1"]);
	assert.deepEqual(ramPool.map((entry) => entry.host).sort(), ["hacknet-server-1", "home", "n00dles"]);
	assert.equal(totalRam, 64 + 128 + 128);
	const stale = fakeNs({ ports: { [HACKNET_PORT]: { time: now - 10 * 60_000, keep: ["hacknet-server-0"] } } });
	assert.equal(keptHacknetHosts(stale).size, 0, "a stopped hash manager keeps nothing");
	assert.equal(readHacknet(stale), null);
});

// --- The manager on a fake hacknet that follows the game's rules ---

class StopSim extends Error {}

/**
 * A BitNode 9 run: hacknet servers with the game's rates and prices, hashes stored up to the capacity (the overflow sold for
 * money, as processAllHacknetServerEarnings does), and the hash upgrades' prices and effects.
 */
function hacknetGame({ money = 0, corp = false, passes = 100, mult = 1, files = {}, scriptIncome = 0 } = {}) {
	const game = { money, servers: [], hashes: 0, levels: {}, corpFunds: 0, clock: 1_700_000_000_000, sold: 0, passes: 0, log: [] };
	const capacity = () => game.servers.reduce((sum, server) => sum + cacheHashes(server.cache), 0);
	const rateOf = (server) => gameHashGainRate(server.level, 0, server.ram, server.cores, mult);
	const level = (name) => game.levels[name] ?? 0;
	const pay = (cost) => { if (!(cost <= game.money)) return false; game.money -= cost; return true; };
	const hacknet = {
		numNodes: () => game.servers.length,
		getNodeStats: (index) => {
			const server = game.servers[index];
			return { name: `hacknet-server-${index}`, level: server.level, ram: server.ram, ramUsed: 0, cores: server.cores, cache: server.cache,
				hashCapacity: cacheHashes(server.cache), production: rateOf(server), timeOnline: 0, totalProduction: 0 };
		},
		getPurchaseNodeCost: () => serverPrice(game.servers.length, 1),
		purchaseNode: () => (pay(serverPrice(game.servers.length, 1)) ? game.servers.push({ level: 1, ram: 1, cores: 1, cache: 1 }) - 1 : -1),
		upgradeLevel: (index) => pay(gameLevelCost(game.servers[index].level, 1, 1)) && (game.servers[index].level++, true),
		upgradeRam: (index) => pay(gameRamCost(game.servers[index].ram, 1, 1)) && (game.servers[index].ram *= 2, true),
		upgradeCore: (index) => pay(gameCoreCost(game.servers[index].cores, 1, 1)) && (game.servers[index].cores++, true),
		upgradeCache: (index) => pay(gameCacheCost(game.servers[index].cache, 1)) && (game.servers[index].cache++, true),
		numHashes: () => game.hashes,
		hashCapacity: () => capacity(),
		getHashUpgrades: () => Object.values(UPGRADE),
		hashCost: (name, count = 1) => gameHashCost(name, level(name), count),
		spendHashes: (name, target = "", count = 1) => {
			const cost = gameHashCost(name, level(name), count);
			if (cost > game.hashes) return false;
			if (name === UPGRADE.corpFunds && !corp) return false;
			game.hashes -= cost;
			game.levels[name] = level(name) + (name === UPGRADE.money ? 0 : count);
			if (name === UPGRADE.money) { game.money += 1e6 * count; game.sold += count; }
			if (name === UPGRADE.corpFunds) game.corpFunds += 1e9 * count;
			return true;
		},
	};
	const ns = fakeNs({
		files,
		overrides: {
			hacknet,
			// Source-File 3 gives the Corporation API outside BitNode 3
			getResetInfo: () => ({ currentNode: 9, ownedSF: new Map(corp ? [[1, 3], [3, 3]] : [[1, 3]]), lastAugReset: game.clock - 3600_000, bitNodeOptions: {} }),
			getPlayer: () => ({
				money: game.money, factions: [], jobs: {},
				mults: { hacknet_node_money: mult, hacknet_node_purchase_cost: 1, hacknet_node_level_cost: 1, hacknet_node_ram_cost: 1, hacknet_node_core_cost: 1 },
			}),
			getTotalScriptIncome: () => [scriptIncome, 0],
			isRunning: () => false,
			scan: () => [],
			hasRootAccess: () => true,
			getServerMaxRam: () => 0,
			corporation: { hasCorporation: () => corp },
			format: { percent: (value) => `${value * 100}%` },
			sleep: async (ms) => {
				game.passes++;
				if (game.passes >= passes) throw new StopSim();
				const seconds = ms / 1000;
				game.clock += ms;
				game.hashes += game.servers.reduce((sum, server) => sum + rateOf(server), 0) * seconds;
				const over = game.hashes - capacity();
				if (over > 0) { game.hashes -= over; game.money += (over / 4) * 1e6; }
			},
		},
	});
	return { ns, game };
}

/** Runs the manager until the sim stops it, with Date.now on the sim's clock. */
async function play(ns, game) {
	const real = Date.now;
	Date.now = () => game.clock;
	try {
		await hashManager(ns);
	} catch (error) {
		if (!(error instanceof StopSim)) throw error;
	} finally {
		Date.now = real;
	}
}

test("regression: in BitNode 9 the hacknet is grown from nothing and its hashes become cash (before, the manager exited and nothing was bought)", async () => {
	const { ns, game } = hacknetGame({ money: 5e6, passes: 360 });
	await play(ns, game);
	assert.ok(game.servers.length >= 3, `servers bought: ${game.servers.length}`);
	assert.ok(game.servers.some((server) => server.level > 1 || server.ram > 1 || server.cores > 1), "and upgraded");
	assert.ok(game.sold > 0, "hashes sold for money");
	assert.ok(game.hashes < 4 + 1e-9, `nothing better to save for, so under one lot is left: ${game.hashes}`);
	const post = ns.portJson(HACKNET_PORT);
	assert.equal(post.title, "Hacknet");
	assert.deepEqual(post.keep, game.servers.map((_, index) => `hacknet-server-${index}`), "no script income: every server keeps its RAM");
});

test("with a corporation the hashes go to its funds while that beats selling", async () => {
	const { ns, game } = hacknetGame({ money: 0, corp: true, passes: 60 });
	for (let index = 0; index < 4; index++) game.servers.push({ level: 100, ram: 64, cores: 8, cache: 3 });
	game.hashes = 150;
	await play(ns, game);
	assert.ok(game.levels[UPGRADE.corpFunds] >= 2, `corporation funds bought: ${game.levels[UPGRADE.corpFunds]}`);
	assert.ok(game.levels[UPGRADE.corpFunds] <= 39, "never at 4,000 hashes or more, where $1b is no better than selling");
	assert.equal(game.sold, 0, "while funds beat selling, the hashes are saved for them rather than sold");
});

test("under the reserve, growth may use the cash only when it pays back sooner than income would refill the reserve", () => {
	assert.equal(reservePaybackLimit({ cash: 2e6, reserve: 1e6, incomePerSecond: 100 }), 0, "at the reserve the stage's budget applies");
	assert.equal(reservePaybackLimit({ cash: 0, reserve: 1e6, incomePerSecond: 0 }), Infinity, "no income: anything that pays back gets there sooner");
	assert.equal(reservePaybackLimit({ cash: 4e5, reserve: 1e6, incomePerSecond: 1e3 }), (1e6 - 4e5) / 1e3, "seconds income needs to refill it");
	// the rule behind the limit: cost c adding g a second reaches the reserve sooner exactly when c / g is under the limit
	const reach = (cash, rate) => (1e6 - cash) / rate;
	const [cash, income, cost] = [4e5, 1e3, 2e5];
	const limit = reservePaybackLimit({ cash, reserve: 1e6, incomePerSecond: income });
	for (const gain of [100, 400]) {
		assert.equal(cost / gain < limit, reach(cash - cost, income + gain) < reach(cash, income), `gain ${gain}: buying is sooner iff payback is under the limit`);
	}
});

test("regression: a fresh run with cash under the stage's reserve still buys a hacknet server that pays back before the reserve would fill (before, nothing was bought until $1m)", async () => {
	const { ns, game } = hacknetGame({ money: 60e3, passes: 3 });
	await play(ns, game);
	assert.ok(game.servers.length >= 1, `the first server ($50k) bought with $60k in hand: ${game.servers.length}`);
	assert.match(ns.logs.join("\n"), /under the \$1\.00m reserve: it refills it sooner/);
});

test("under the reserve, a server that pays back slower than income refills it is not bought", async () => {
	// $50k/s (the "early" stage, $1m reserve) refills the reserve in under 20 seconds; the first server pays back in 200 seconds
	const { ns, game } = hacknetGame({ money: 60e3, passes: 3, scriptIncome: 5e4 });
	await play(ns, game);
	assert.equal(game.servers.length, 0);
	assert.match(ns.logs.join("\n"), /only buys that refill it sooner may use \(payback under/);
});

test("the kill switch hacknetHashes.enabled false leaves the hacknet alone", async () => {
	const { ns, game } = hacknetGame({ money: 5e6, files: { "data/config.json": JSON.stringify({ hacknetHashes: { enabled: false } }) } });
	await play(ns, game);
	assert.equal(game.servers.length, 0);
	assert.match(ns.logs.join("\n"), /hacknetHashes\.enabled is false/);
});

test("before an install the hashes go to corporation funds while that beats selling, the rest to cash", async () => {
	const { ns, game } = hacknetGame({ corp: true });
	game.servers.push({ level: 1, ram: 1, cores: 1, cache: 5 });
	game.hashes = 1100;
	await cashOut(ns);
	// corporation funds at 100, 200, 300 and 400 hashes take 1,000; the 5th costs 500, more than the 100 left, which sell as 25 lots
	assert.equal(game.corpFunds, 4e9);
	assert.equal(game.sold, 25);
	assert.equal(game.hashes, 0);
	assert.match(ns.terminal.join("\n"), /before the install/);
});

test("regression: scripts that walk every server skip hacknet servers before asking for their money (the game throws: xp-farm crashed in BitNode 9)", async () => {
	const { isHackable } = await import("/utils/targets.js");
	const { bestTarget } = await import("/hack/xp-farm.js");
	const network = { home: ["n00dles", "hacknet-server-0"], n00dles: ["home"], "hacknet-server-0": ["home"] };
	const refuse = (host) => {
		if (host.startsWith("hacknet-server-")) throw new Error(`Cannot be executed on ${host}. The server must not be a hacknet server.`);
	};
	const ns = fakeNs({
		overrides: {
			scan: (host) => network[host] ?? [],
			hasRootAccess: () => true,
			getHackingLevel: () => 100,
			getServerMaxMoney: (host) => { refuse(host); return 1e6; },
			getServerRequiredHackingLevel: (host) => { refuse(host); return 1; },
			getServerBaseSecurityLevel: (host) => { refuse(host); return 10; },
			getWeakenTime: (host) => { refuse(host); return 10_000; },
			serverExists: () => true,
			dnet: { isDarknetServer: () => false },
		},
	});
	assert.equal(isHackable(ns, "hacknet-server-0", 100), false, "never a hacking target");
	assert.equal(isHackable(ns, "n00dles", 100), true);
	assert.equal(bestTarget(ns, 60), "n00dles", "the XP farm picks among the hackable servers without throwing");
});

// --- hash-manager.js reading what other scripts post (ports 24, 27, 35, 36), and the game refusing a purchase ---

/** The sim with a few ports served as live objects (the game's peek returns what was written, not a string). */
function playWith({ live = {}, ports = {}, files = {}, passes = 20, scriptIncome = 1e6, setup = () => {}, wrap = {} } = {}) {
	const { ns, game } = hacknetGame({ money: 0, passes, files, scriptIncome });
	for (let index = 0; index < 3; index++) game.servers.push({ level: 100, ram: 64, cores: 4, cache: 6 });
	game.hashes = 300;
	const base = ns.peek;
	ns.peek = (port) => (port in live ? live[port](game) : port in ports ? JSON.stringify(ports[port](game)) : base(port));
	for (const [name, fn] of Object.entries(wrap)) {
		const real = ns.hacknet[name];
		ns.hacknet[name] = (...args) => fn(real, game, ...args);
	}
	setup(game, ns);
	return { ns, game };
}
const RUN_START = 1_700_000_000_000 - 3600_000; // the sim's lastAugReset
const FRESH = (game) => ({ perSecond: 1e6, time: game.clock });
const bought = (game, upgrade) => game.levels[upgrade] ?? 0;

test("a phase of studying that player-work posts for this run buys the study upgrade; a post from an earlier run, or an announced one, does not", async () => {
	const post = (over) => (game) => ({ studyStarted: true, studyAnnounced: false, resetAt: RUN_START, ...over });
	const run = async (over) => {
		const { ns, game } = playWith({ ports: { 35: post(over) }, passes: 60 });
		await play(ns, game);
		return bought(game, UPGRADE.study);
	};
	assert.ok(await run({}) >= 1, "studying this run, long enough that the saved time beats selling");
	assert.equal(await run({ resetAt: 1 }), 0, "a post from before the last install is not this run's");
	assert.equal(await run({ studyAnnounced: true }), 0, "the phase is over once it is announced");
});

test("a gym phase counts only while player-work keeps renewing trainNeededAt", async () => {
	const run = async (age) => {
		const { ns, game } = playWith({ ports: { 35: (g) => ({ trainedBy: "gym", trainNeededAt: g.clock - age, resetAt: RUN_START }) }, passes: 60 });
		await play(ns, game);
		return bought(game, UPGRADE.gym);
	};
	assert.ok(await run(10_000) >= 1, "renewed a few seconds ago: the gym upgrade pays");
	assert.equal(await run(30 * 60_000), 0, "last renewed half an hour ago: the training ended");
});

test("Bladeburner rank is bought on a measured rate that is positive, recent and from a running division, not otherwise", async () => {
	const run = async ({ rate = 1, state = "run", lastAge = 0 } = {}) => {
		const { ns, game } = playWith({
			passes: 20,
			ports: { 36: (g) => ({ state, stateTime: g.clock, rank: [{ t: g.clock - lastAge - 400_000, rank: 0 }, { t: g.clock - lastAge, rank: 400 * rate }] }) },
		});
		await play(ns, game);
		return bought(game, UPGRADE.bladeburnerRank);
	};
	assert.ok(await run() >= 1, "1 rank/s at $1m/s: 100 rank is worth $100m, more than selling its 250 hashes");
	assert.equal(await run({ rate: 100 }), 0, "at 100 rank/s the 100 rank is 1s of income, worth less than selling its price");
	assert.equal(await run({ rate: -1 }), 0, "a falling rank is never worth hashes");
	assert.equal(await run({ state: "hold" }), 0, "only while the division is running");
	assert.equal(await run({ lastAge: 20 * 60_000 }), 0, "samples that stopped coming are not a rate");
});

test("max money goes to the batcher's main target while the batcher earns and its stats are fresh", async () => {
	const run = async ({ age = 0, source = true, targets = { phantasy: {} } } = {}) => {
		const { ns, game } = playWith({
			scriptIncome: 0, live: { 24: source ? FRESH : () => null, 27: (g) => ({ time: g.clock - age, targets }) }, passes: 20,
		});
		const calls = [];
		const real = ns.hacknet.spendHashes;
		ns.hacknet.spendHashes = (name, target, count) => { if (name === UPGRADE.maxMoney) calls.push(target); return real(name, target, count); };
		await play(ns, game);
		return calls;
	};
	assert.ok((await run()).every((target) => target === "phantasy") && (await run()).length >= 1, "bought on the target the batcher posts");
	assert.equal((await run({ age: 10 * 60_000 })).length, 0, "stats older than five minutes are not trusted");
	assert.equal((await run({ source: false })).length, 0, "no batcher income, no target to improve");
	assert.equal((await run({ targets: {} })).length, 0, "no targets posted");
});

test("an upgrade the game refuses is tried again after the retry delay, not every pass", async () => {
	const count = async (passes) => {
		const { ns, game } = playWith({
			passes, ports: { 36: (g) => ({ state: "run", stateTime: g.clock, rank: [{ t: g.clock - 400_000, rank: 0 }, { t: g.clock, rank: 400 }] }) },
			wrap: { spendHashes: (real, game, name, ...rest) => (name === UPGRADE.bladeburnerRank ? false : real(name, ...rest)) },
		});
		let tries = 0;
		const inner = ns.hacknet.spendHashes;
		ns.hacknet.spendHashes = (name, ...rest) => { if (name === UPGRADE.bladeburnerRank) tries++; return inner(name, ...rest); };
		await play(ns, game);
		return { tries, log: ns.logs.join("\n") };
	};
	const early = await count(40);  // 400 simulated seconds, under the 10-minute delay
	assert.equal(early.tries, 1, "asked once, then left alone for the delay");
	assert.match(early.log, /the game refused Exchange for Bladeburner Rank/);
	const late = await count(130);  // past 10 minutes
	assert.ok(late.tries >= 2 && late.tries <= 3, `asked again after the delay: ${late.tries}`);
});

test("regression: garbage on the ports and in the reset log is ignored (the manager keeps growing and spending)", async () => {
	const { ns, game } = hacknetGame({ money: 5e6, passes: 360, files: { "data/reset-log.json": "{not json" } });
	const base = ns.peek;
	ns.peek = (port) => (port === 35 || port === 27 || port === 36 || port === 24 ? "garbage{" : base(port));
	await play(ns, game);
	assert.ok(game.servers.length >= 1, "still bought servers");
	assert.ok(game.sold > 0, "still sold hashes");
});

test("storage is bought when the upgrade being saved for does not fit, if the cache costs less than it is worth", async () => {
	const { ns, game } = hacknetGame({ money: 5e9, corp: true, passes: 8 });
	game.servers.push({ level: 150, ram: 128, cores: 6, cache: 1 });
	game.hashes = 40;
	await play(ns, game);
	assert.ok(game.servers[0].cache > 1, `cache level ${game.servers[0].cache}`);
});

test("hacknet RAM is lent to scripts when the rest of the network earns more per GB than the hashes, and hacknet servers do not count as script RAM", async () => {
	const lend = async (scriptIncome) => {
		const { ns, game } = playWith({ scriptIncome, passes: 5 });
		const net = { home: ["big", "hacknet-server-0", "hacknet-server-1", "hacknet-server-2"], big: ["home"] };
		ns.scan = (host) => net[host] ?? ["home"];
		ns.getServerMaxRam = (host) => (host.startsWith("hacknet-server-") ? 1e6 : host === "big" ? 64 : 0);
		ns.hasRootAccess = () => true;
		await play(ns, game);
		return ns.portJson(HACKNET_PORT).keep;
	};
	assert.equal((await lend(0)).length, 3, "no script income: nothing to lend for");
	assert.equal((await lend(1e9)).length, 0, "scripts earn far more per GB: all hacknet RAM goes to them");
});

// --- Mutation gaps (npm run mutate -- hacknet/hash-manager.js): the manager's exits, its status post and its guards ---

test("the manager leaves hacknet purchases alone where they make money, not hashes: no hash servers in the run, or nodes that hold no hashes", async () => {
	const noHashServers = hacknetGame({ money: 5e6, passes: 5 });
	noHashServers.ns.getResetInfo = () => ({ currentNode: 1, ownedSF: new Map(), lastAugReset: noHashServers.game.clock - 3600_000, bitNodeOptions: {} });
	await play(noHashServers.ns, noHashServers.game);
	assert.equal(noHashServers.game.servers.length, 0, "no hash servers in this run and no nodes yet: nothing bought");
	assert.match(noHashServers.ns.logs.join("\n"), /hacknet purchases make money here/);

	const moneyNodes = hacknetGame({ money: 5e6, passes: 5 });
	moneyNodes.game.servers.push({ level: 1, ram: 1, cores: 1, cache: 1 });
	const stats = moneyNodes.ns.hacknet.getNodeStats;
	moneyNodes.ns.hacknet.getNodeStats = (index) => ({ ...stats(index), hashCapacity: 0 });
	await play(moneyNodes.ns, moneyNodes.game);
	assert.equal(moneyNodes.game.servers.length, 1, "a node that holds no hashes is a money node: not grown here");
	assert.match(moneyNodes.ns.logs.join("\n"), /hacknet purchases make money here/);
});

test("an idle growth line is printed once while it stays the same, and a pass that bought something prints no blank line", async () => {
	const stable = hacknetGame({ money: 0, passes: 6 });
	await play(stable.ns, stable.game);
	assert.equal(stable.ns.logs.filter((line) => line.startsWith("[hash] growth idle")).length, 1, "the same reason on five more passes is not repeated");
	const buying = hacknetGame({ money: 5e6, passes: 60 });
	await play(buying.ns, buying.game);
	assert.ok(buying.ns.logs.length > 0);
	assert.ok(buying.ns.logs.every((line) => line.trim() !== ""), "no empty log lines");
});

test("at the server limit there is no new server to price and the manager keeps running", async () => {
	const { ns, game } = hacknetGame({ money: 5e12, passes: 4 });
	for (let index = 0; index < SERVER.maxServers; index++) game.servers.push({ level: 1, ram: 1, cores: 1, cache: 1 });
	await play(ns, game);
	assert.equal(game.servers.length, SERVER.maxServers, "no 21st server");
});

test("the status post says what was spent and which kept servers still run scripts, and says neither when it has nothing to report", async () => {
	const post = async (ramUsed) => {
		const { ns, game } = playWith({ scriptIncome: 0, passes: 5 });
		const stats = ns.hacknet.getNodeStats;
		ns.hacknet.getNodeStats = (index) => ({ ...stats(index), ramUsed: index === 0 ? ramUsed : 0 });
		await play(ns, game);
		return ns.portJson(HACKNET_PORT).lines;
	};
	const busy = await post(4);
	assert.match(busy[1], /^hashes: .*spent on /, "the spending line reports what was spent");
	assert.doesNotMatch(busy[1], /nothing to spend yet/);
	assert.match(busy[3], /; 1 still run scripts \(/, "one kept server has a script on it");
	const idle = await post(0);
	assert.doesNotMatch(idle[3], /still run scripts/);
});

test("corporation funds need both the Corporation API and a corporation; either one missing leaves them alone", async () => {
	const attempts = async ({ api, has }) => {
		const { ns, game } = playWith({ scriptIncome: 0, passes: 5 });
		const info = ns.getResetInfo();
		ns.getResetInfo = () => ({ ...info, ownedSF: new Map(api ? [[1, 3], [3, 3]] : [[1, 3]]) });
		ns.corporation = { hasCorporation: () => has };
		let tries = 0;
		const real = ns.hacknet.spendHashes;
		ns.hacknet.spendHashes = (name, ...rest) => { if (name === UPGRADE.corpFunds) tries++; return real(name, ...rest); };
		await play(ns, game);
		return tries;
	};
	assert.ok(await attempts({ api: true, has: true }) >= 1, "both: the funds are bought");
	assert.equal(await attempts({ api: true, has: false }), 0, "the API but no corporation");
	assert.equal(await attempts({ api: false, has: true }), 0, "a corporation the run's API can't reach");
});

test("a Bladeburner post with no rank samples, or too few, is no rate and not a crash", async () => {
	for (const rank of [[], undefined, [{ t: 0, rank: 0 }]]) {
		const { ns, game } = playWith({ passes: 20, ports: { 36: (g) => ({ state: "run", stateTime: g.clock, rank }) } });
		await play(ns, game);
		assert.equal(bought(game, UPGRADE.bladeburnerRank), 0, `rank samples ${JSON.stringify(rank)}`);
	}
});

test("max money needs the batcher's own posted rate: income from running scripts alone has no target to improve", async () => {
	const { ns, game } = playWith({
		scriptIncome: 1e6, live: { 24: () => null, 27: (g) => ({ time: g.clock, targets: { phantasy: {} } }) }, passes: 20,
	});
	await play(ns, game);
	assert.equal(bought(game, UPGRADE.maxMoney), 0, "scripts earn $1m/s and the target is posted, but the batcher is not what earns it");
});

test("with no hash production multiplier there is no new server to price, even while the game would sell one", async () => {
	const { ns, game } = hacknetGame({ money: 5e6, passes: 3, mult: 0 });
	await play(ns, game);
	assert.equal(game.servers.length, 0, "a server that makes no hashes is not bought, and pricing it does not crash the pass");
});
