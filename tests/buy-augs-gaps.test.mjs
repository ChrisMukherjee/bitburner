// singularity/buy-augs.js: the decisions and printed advice that the other buy-augs tests left to chance (found with
// `npm run mutate -- singularity/buy-augs.js`). Part 1 feeds decideReset plain numbers; part 2 runs main for what it reads
// (NeuroFlux config, Red Pill and daemon, the Bladeburner port, hack exp samples) and what --dry prints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { loadConfig } from "/utils/config.js";
import { main, setAugConfig, decideReset } from "/singularity/buy-augs.js";

const HOUR = 3600_000;
const MINUTE = 60_000;
const NOW = 1_700_000_000_000;
const FLAT = { growth: 0, dampHours: 1.5, maxMult: 4, source: "flat", samples: 0 };

function useConfig(ruleChanges = {}) {
	const augments = loadConfig(fakeNs()).augments;
	Object.assign(augments.resetRule, ruleChanges);
	setAugConfig(augments);
	return augments;
}

function context(changes = {}) {
	return {
		queued: [], plan: [], upcoming: [], cash: 0, homeCash: 0, income: 0, incomeModel: FLAT,
		sinceInstallMs: 2 * HOUR, neuroflux: null, favors: [], daedalus: null, push: null, endgame: null,
		ratesMeasured: true, ...changes,
	};
}
const coming = (etaMs, extra = {}) => ({ aug: "Big", faction: "F", repNeeded: 1, missing: 1, price: 1e8, value: 1, etaMs, ...extra });

// --- decideReset wording that carries the decision ---

test("the wait reason names the augment a later moment adds", () => {
	useConfig();
	const decision = decideReset(context({ queued: ["small"], upcoming: [coming(30 * MINUTE)], cash: 1e9, homeCash: 1e9 }));
	assert.equal(decision.reset, false);
	assert.match(decision.reason, /for Big gives/, "the augment that arrives later is named");
});

test("with nothing ready, the reason adds when the first batch comes only if an augment unlocks in time", () => {
	useConfig();
	const withNote = decideReset(context({ upcoming: [coming(30 * MINUTE)], cash: 1e9, homeCash: 1e9 }));
	assert.equal(withNote.reset, false);
	assert.match(withNote.reason, /First batch worth it in about .*: Big\./);
	const without = decideReset(context());
	assert.doesNotMatch(without.reason, /First batch/, "no later batch, no note");
});

test("Daedalus donations: the reason says 'affordable now' with the money at hand and 'earned in about' while it is still to come", () => {
	useConfig();
	const daedalus = { favor: 150, rep: 0, rate: 0, redPillRep: 2.5e6, threshold: 150, joinAgeMs: HOUR, repMult: 1 };
	const rich = decideReset(context({ queued: ["X"], cash: 1e13, homeCash: 1e13, daedalus }));
	assert.match(rich.reason, /affordable now/);
	assert.doesNotMatch(rich.reason, /earned in about/);
	const earning = decideReset(context({ queued: ["X"], cash: 0, homeCash: 0, income: 1e9, daedalus }));
	assert.match(earning.reason, /earned in about/);
	assert.doesNotMatch(earning.reason, /affordable now/);
});

test("rep rates not measured yet holds the decision only while an augment is on the way (the flag comes from the plan's rates)", () => {
	useConfig();
	const waiting = decideReset(context({ queued: ["X"], upcoming: [coming(null)], ratesMeasured: false }));
	assert.match(waiting.reason, /Measuring rep rates/);
});

// --- main: what it reads from the game ---

/** A small game world for main --plan / --dry. */
function world({ factions = {}, augs = {}, installed = [], owned = [], cash = 1e12, args = { plan: true }, files = {}, ports = {}, config = {},
	servers = [], lastReset = NOW - 3 * HOUR, income = 0, player = {} } = {}) {
	const ns = fakeNs({
		files: { "data/config.json": JSON.stringify(config), ...files }, ports,
		overrides: {
			flags: (schema) => ({ ...Object.fromEntries(schema.map(([name, value]) => [name, value])), ...args }),
			getResetInfo: () => ({ currentNode: 1, ownedSF: new Map([[4, 3]]), lastAugReset: lastReset, ownedAugs: new Map() }),
			getPlayer: () => ({
				factions: Object.keys(factions), money: cash, mults: { faction_rep: 1 }, exp: { hacking: 1000 }, skills: { hacking: 500 }, ...player,
			}),
			getServerMoneyAvailable: () => cash,
			getTotalScriptIncome: () => [income, 0],
			// Money by source agrees with `income`: what it earned over the run so far (buy-augs counts every source as income).
			getMoneySources: () => ({ sinceInstall: { hacking: income * (NOW - lastReset) / 1000 }, sinceStart: { hacking: 1e9 } }),
			getFavorToDonate: () => 150,
			serverExists: (name) => servers.includes(name),
			getServerRequiredHackingLevel: () => 3000,
			format: { number: (v) => String(Math.round(v)), percent: (v) => `${Math.round(v * 100)}%`, time: (ms) => `${Math.round(ms / 1000)}s` },
			spawn: () => {},
			singularity: {
				getOwnedAugmentations: (purchased) => (purchased ? [...installed, ...owned] : installed),
				getFactionRep: (faction) => factions[faction]?.rep ?? 0,
				getAugmentationsFromFaction: (faction) => factions[faction]?.augs ?? [],
				getAugmentationStats: (aug) => augs[aug]?.stats ?? {},
				getAugmentationRepReq: (aug) => augs[aug]?.rep ?? 0,
				getAugmentationPrice: (aug) => augs[aug]?.price ?? 1e6,
				getFactionFavor: () => 0,
				getFactionInviteRequirements: () => [],
				getAugmentationFactions: () => [],
			},
		},
	});
	return { ns, plan: () => JSON.parse(ns.files["data/aug-plan.json"]) };
}

async function run(options) {
	const realNow = Date.now;
	Date.now = () => NOW;
	try {
		const w = world(options);
		await main(w.ns);
		return w;
	} finally {
		Date.now = realNow;
	}
}

const NF = "NeuroFlux Governor";
const nfAug = { price: 1e6, rep: 500, stats: { hacking: 1.01 } };
const hackAug = (price, rep) => ({ price, rep, stats: { hacking: 1.15 } });

test("augments.neuroflux false: NeuroFlux levels are not part of the batch, and none is planned without a faction that sells it", async () => {
	const factions = { CyberSec: { rep: 5000, augs: [NF] } };
	const on = await run({ factions, augs: { [NF]: nfAug } });
	assert.ok(on.plan().decision.curve[0].neuroflux > 0, "with the setting on, the cash buys NeuroFlux");
	const off = await run({ factions, augs: { [NF]: nfAug }, config: { augments: { neuroflux: false } } });
	assert.equal(off.plan().decision.curve[0].neuroflux, 0, "setting off");
	const noSeller = await run({ factions: { CyberSec: { rep: 5000, augs: [] } }, augs: { [NF]: nfAug } });
	assert.equal(noSeller.plan().decision.curve[0].neuroflux, 0, "no joined faction sells it");
});

test("the Red Pill rule applies only with The Red Pill installed and the daemon's server present", async () => {
	const factions = { CyberSec: { rep: 5000, augs: ["Cheap"] } };
	const augs = { Cheap: hackAug(1e6, 100), "The Red Pill": hackAug(1e6, 100) };
	const both = await run({ factions, augs, installed: ["The Red Pill"], servers: ["w0r1d_d43m0n"] });
	assert.match(both.plan().decision.reason, /The Red Pill is installed/);
	const noDaemon = await run({ factions, augs, installed: ["The Red Pill"], servers: [] });
	assert.doesNotMatch(noDaemon.plan().decision.reason, /The Red Pill is installed/, "no daemon server: the normal rule");
	const noPill = await run({ factions, augs, installed: [], servers: ["w0r1d_d43m0n"] });
	assert.doesNotMatch(noPill.plan().decision.reason, /The Red Pill is installed/, "daemon but no Red Pill: the normal rule");
});

test("ratesMeasured: the plan's own rates decide whether an augment on the way holds the reset", async () => {
	const factions = { CyberSec: { rep: 900, augs: ["Far", "Have"] } };
	const augs = { Far: hackAug(3e6, 5000), Have: hackAug(1e6, 100) };
	const first = await run({ factions, augs });
	assert.match(first.plan().decision.reason, /Measuring rep rates/, "no earlier check: no rates yet");
	const last = { time: NOW - 10 * MINUTE, checkedAt: NOW - 10 * MINUTE, rep: { CyberSec: 600 }, perSecond: {} };
	const second = await run({ factions, augs, files: { "data/aug-plan.json": JSON.stringify(last) } });
	assert.ok(Object.keys(second.plan().perSecond).length > 0);
	assert.doesNotMatch(second.plan().decision.reason, /Measuring rep rates/, "rates measured: the rule decides");
});

// Bladeburner state on port 36: the Black Op hold sets in only on the route (boot, train, run, or hold with a combat plan).
const COMBAT_STATS = { strength: 1.1, defense: 1.1, dexterity: 1.1, agility: 1.1 };
function blackOpWorld(post, extra = {}) {
	const stat = (value) => ({ strength: value, defense: value, dexterity: value, agility: value });
	return {
		factions: { CyberSec: { rep: 5000, augs: ["Combat"] } },
		augs: { Combat: { price: 1e6, rep: 100, stats: COMBAT_STATS } },
		owned: ["Combat"], lastReset: NOW - 8 * HOUR,
		player: { skills: { hacking: 500, ...stat(1389) }, exp: { hacking: 1000, ...stat(1e9) } },
		ports: { 36: post }, ...extra,
	};
}
const bbPost = (changes = {}) => ({
	state: "run", stateTime: NOW - MINUTE,
	actions: { rank: 74_000, blackOp: { name: "Operation Wallace", rank: 75_000, chance: 0.85 } },
	rank: [{ t: NOW - HOUR, rank: 71_000 }, { t: NOW, rank: 74_000 }],
	...changes,
});

test("Black Op hold: the route states hold the reset, 'off', a stale state and 'hold' without a combat plan don't", async () => {
	const held = async (post) => /^Bladeburner:/.test((await run(blackOpWorld(post))).plan().decision.reason);
	assert.equal(await held(bbPost()), true, "state run");
	assert.equal(await held(bbPost({ state: "boot" })), true, "boot");
	assert.equal(await held(bbPost({ state: "train" })), true, "train");
	assert.equal(await held(bbPost({ state: "off" })), false, "off");
	assert.equal(await held(bbPost({ stateTime: NOW - 20 * MINUTE })), false, "an old state counts as off");
	assert.equal(await held(bbPost({ state: "hold", plan: { route: "combat" } })), true, "hold with the combat route");
	assert.equal(await held(bbPost({ state: "hold", plan: { route: "hacking" } })), false, "hold with another route");
	assert.equal(await held(bbPost({ state: "hold" })), false, "hold with no plan");
});

test("Black Op hold needs a named next Black Op", async () => {
	const nameless = bbPost({ actions: { rank: 74_000, blackOp: { rank: 75_000, chance: 0.85 } } });
	const w = await run(blackOpWorld(nameless));
	assert.doesNotMatch(w.plan().decision.reason, /^Bladeburner:/);
	assert.doesNotMatch(w.plan().decision.reason, /undefined/);
	// A rank or chance that isn't a number never holds a reset either. (Mutating the second `||` of that check is equivalent:
	// blackOpHoldRule itself returns null for a chance that isn't above 0 and for a rank that makes the wait NaN.)
	for (const blackOp of [{ name: "Op", rank: "x", chance: 0.85 }, { name: "Op", rank: 75_000, chance: "x" }, { name: "Op", rank: 75_000 }]) {
		const bad = await run(blackOpWorld(bbPost({ actions: { rank: 74_000, blackOp } })));
		assert.doesNotMatch(bad.plan().decision.reason, /^Bladeburner:/, JSON.stringify(blackOp));
	}
});

// hack exp rate between two checks (read by the after-Red-Pill rule)
test("hack exp rate: kept between checks closer than minRateGapMs, measured in range, dropped when too old", async () => {
	const withLast = (ageMs) => ({
		"data/aug-plan.json": JSON.stringify({ checkedAt: NOW - ageMs, time: NOW - ageMs, rep: {}, perSecond: {}, hackExp: { time: NOW - ageMs, exp: 1000, perSecond: 7 } }),
	});
	const at = async (ageMs) => (await run({ files: withLast(ageMs), player: { exp: { hacking: 2000 } } })).plan().hackExp;
	const near = await at(MINUTE);
	assert.equal(near.perSecond, 7, "under two minutes: the earlier reading stays");
	assert.equal(near.time, NOW - MINUTE);
	const range = await at(10 * MINUTE);
	assert.ok(Math.abs(range.perSecond - 1000 / 600) < 1e-9, `1000 exp in 600 s, got ${range.perSecond}`);
	assert.equal(range.time, NOW);
	const old = await at(4 * HOUR);
	assert.equal(old.perSecond, 0, "over three hours: not a rate");
	assert.equal(old.time, NOW);
});

// --- --dry printing ---

const dry = (options) => run({ args: { dry: true }, ...options });
const lines = (w) => w.ns.terminal.join("\n");

test("--dry: the table header shows only when augments are listed", async () => {
	const some = await dry({ factions: { CyberSec: { rep: 5000, augs: ["Cheap"] } }, augs: { Cheap: hackAug(1e6, 100) } });
	assert.match(lines(some), /price now/);
	const none = await dry({ factions: { CyberSec: { rep: 5000, augs: [] } } });
	assert.doesNotMatch(lines(none), /price now/);
});

test("--dry: the time to afford everything is 'never' with no income and a time with income", async () => {
	const options = { cash: 1e6, factions: { CyberSec: { rep: 5000, augs: ["Pricey"] } }, augs: { Pricey: hackAug(5e9, 100) } };
	assert.match(lines(await dry(options)), /about never \(no income\) on the income curve/);
	const earning = lines(await dry({ ...options, income: 1e6 }));
	assert.match(earning, /on the income curve/);
	assert.doesNotMatch(earning, /never \(no income\)/);
});

test("--dry: the 'Reset at' line starts with now and shows only the chosen moments", async () => {
	const w = await dry({ factions: { CyberSec: { rep: 5000, augs: ["Cheap"] } }, augs: { Cheap: hackAug(1e6, 100) } });
	const line = w.ns.terminal.find((text) => text.startsWith("Reset at:"));
	assert.ok(line, "printed");
	assert.match(line, /^Reset at: now x/);
	assert.doesNotMatch(line, /\+(20|45|90)m/, "20, 45 and 90 minutes are not among the moments shown");
});

test("--dry: a RESET NOW that needs corporation shares says how much to sell, and not otherwise", async () => {
	const factions = { CyberSec: { rep: 5000, augs: ["Pricey"] } };
	const augs = { Pricey: hackAug(5e8, 100) };
	const shares = { 26: { time: NOW, value: 1e8 }, 48: { lines: [], shares: { time: NOW - MINUTE, cash: 1e9 } } };
	const selling = await dry({ cash: 1e6, factions, augs, ports: shares });
	assert.match(lines(selling), /RESET NOW/);
	assert.match(lines(selling), /Sell corporation shares for/);
	const rich = await dry({ cash: 1e12, factions, augs, ports: shares });
	assert.match(lines(rich), /RESET NOW/);
	assert.doesNotMatch(lines(rich), /Sell corporation shares/, "cash covers it");
});
