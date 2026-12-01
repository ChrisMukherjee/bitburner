// The reset itself, after the rule says RESET: singularity/auto-reset.js (stop everything, sell stocks,
// buy, install), singularity/workers/aug-buyer.js (what gets bought, NeuroFlux against home upgrades) and
// singularity/install-augs.js (its safeguard, home upgrades, then the install). A wrong step here can't be
// undone in game: an install with nothing bought, or stocks lost to the reset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { fakeWorld } from "./support/fake-world.mjs";
import { resetNow } from "/singularity/auto-reset.js";
import { main as buyerMain } from "/singularity/workers/aug-buyer.js";
import { main as installMain } from "/singularity/install-augs.js";

const PLAN = "data/aug-plan.json";
const NEUROFLUX = "NeuroFlux Governor";

/** A plan as buy-augs.js --plan writes it, deciding RESET. */
function plan(changes = {}) {
	return {
		checkedAt: Date.now(), queued: [], affordable: ["A"], cost: 1e9, buyList: [{ aug: "A", faction: "F" }],
		neurofluxFaction: "F", decision: { reset: true, push: false, reason: "test", value: 1, rate: 1, curve: [{ inMinutes: 0, augs: 1, neuroflux: 0 }] },
		...changes,
	};
}

// --- auto-reset.js resetNow ---

/** A world where the buyer records `bought` in the plan and every helper finishes at once. */
function resetWorld({ bought = { augs: ["A"], neuroflux: 0 }, buyerWrites = true, planChanges = {} } = {}) {
	const order = [];
	const world = fakeWorld({
		homeRam: 256,
		servers: { "pserv-0": { ram: 64 } },
		files: { [PLAN]: JSON.stringify(plan(planChanges)) },
		onExec: (script, args, game) => {
			order.push([script, ...args].join(" "));
			if (script === "singularity/workers/aug-buyer.js" && buyerWrites) {
				const current = JSON.parse(game.ns.read(PLAN));
				current.lastBuy = { at: Date.now(), ...bought };
				game.ns.write(PLAN, JSON.stringify(current), "w");
			}
			// startup.js and the installer would keep going; everything else here is a one-shot.
			return { exits: !["startup.js", "singularity/install-augs.js"].includes(script) };
		},
	});
	world.copied.get("pserv-0").add("stocks/stock-trader.js");
	return { world, order };
}

test("reset order: stop home, stop every stock trader, sell stocks, buy, then install", async () => {
	const { world, order } = resetWorld();
	world.start("hack/batcher.js");
	world.start("stocks/stock-trader.js", "pserv-0", ["--buy-4s"]);
	world.start("hack/workers/hack.js", "pserv-0");
	const installed = await resetNow(world.ns, plan());
	assert.equal(installed, true);
	assert.deepEqual(order, [
		"stocks/stock-trader.js --liquidate --no-buy-tix",
		"singularity/workers/aug-buyer.js",
		"singularity/install-augs.js --force startup.js",
	]);
	assert.ok(!world.names("home").includes("hack/batcher.js"), "home was cleared for the buyer");
	assert.ok(!world.names().includes("stocks/stock-trader.js"), "no trader left to buy back in");
	assert.ok(world.names("pserv-0").includes("hack/workers/hack.js"), "workers elsewhere keep running");
});

test("reset order with corporation shares: stocks sold, then the shares the batch needs (plan shareSale), then buy and install", async () => {
	const { world, order } = resetWorld({ planChanges: { shareSale: 2.5e9 } });
	const installed = await resetNow(world.ns, plan({ shareSale: 2.5e9 }));
	assert.equal(installed, true);
	assert.deepEqual(order, [
		"stocks/stock-trader.js --liquidate --no-buy-tix",
		"corp/workers/sell-shares.js 2500000000",
		"singularity/workers/aug-buyer.js",
		"singularity/install-augs.js --force startup.js",
	]);
});

test("the buyer got nothing the advice counted: no install, startup.js runs again", async () => {
	// The advice counted a NeuroFlux level, but the buyer gave the cash to a home upgrade instead.
	const advice = { decision: { reset: true, push: false, reason: "nf", curve: [{ inMinutes: 0, augs: 0, neuroflux: 1 }] }, affordable: [] };
	const { world, order } = resetWorld({ bought: { augs: [], neuroflux: 0 }, planChanges: advice });
	const installed = await resetNow(world.ns, plan(advice));
	assert.equal(installed, false);
	assert.ok(!order.some((line) => line.startsWith("singularity/install-augs.js")), "never installs");
	assert.ok(world.names("home").includes("startup.js"), "startup.js restarted");
	assert.ok(world.ns.terminal.some((line) => /Not installing/.test(line)));
});

test("nothing new to buy but augments already bought (by hand): installs", async () => {
	const advice = { affordable: [], queued: ["Bought earlier"], decision: { reset: true, push: false, reason: "x", curve: [{ inMinutes: 0, augs: 0, neuroflux: 0 }] } };
	const { world, order } = resetWorld({ bought: { augs: [], neuroflux: 0 }, planChanges: advice });
	assert.equal(await resetNow(world.ns, plan(advice)), true);
	assert.ok(order.includes("singularity/install-augs.js --force startup.js"));
});

test("the buyer didn't record a pass (crashed): no install", async () => {
	const { world, order } = resetWorld({ buyerWrites: false });
	assert.equal(await resetNow(world.ns, plan()), false);
	assert.ok(!order.some((line) => line.startsWith("singularity/install-augs.js")));
	assert.ok(world.names("home").includes("startup.js"));
});

test("a Daedalus push counts its fill list, not the usual plan", async () => {
	const advice = { affordable: [], daedalusPush: { fill: ["cheap1", "cheap2"] }, decision: { reset: true, push: true, reason: "push", curve: [{ inMinutes: 0, augs: 0, neuroflux: 3 }] } };
	const { world } = resetWorld({ bought: { augs: [], neuroflux: 0 }, planChanges: advice });
	assert.equal(await resetNow(world.ns, plan(advice)), false, "the fill wasn't bought: no install");
});

// --- aug-buyer.js ---

/**
 * A shop: prices rise 1.9x after each purchase (NeuroFlux a further 1.14x per level). `needs` maps an
 * augment to one that must be bought first. Returns the ns and the shop's state.
 */
function shop({ money, prices, needs = {}, neurofluxPrice = Infinity, gates = {}, planChanges = {} }) {
	const state = { money, prices: { ...prices, [NEUROFLUX]: neurofluxPrice }, owned: [] };
	const ns = fakeNs({
		files: { [PLAN]: JSON.stringify(plan({ buyList: Object.keys(prices).map((aug) => ({ aug, faction: "F" })), affordable: Object.keys(prices), ...planChanges })) },
		ports: { 33: gates },
		overrides: {
			flags: () => ({ reserve: 0, _: [] }),
			getServerMoneyAvailable: () => state.money,
			singularity: {
				getAugmentationPrice: (aug) => state.prices[aug],
				purchaseAugmentation: (faction, aug) => {
					const price = state.prices[aug];
					if (price > state.money || (needs[aug] && !state.owned.includes(needs[aug]))) return false;
					state.money -= price;
					state.owned.push(aug);
					for (const name of Object.keys(state.prices)) state.prices[name] *= 1.9;
					if (aug === NEUROFLUX) state.prices[NEUROFLUX] *= 1.14;
					return true;
				},
			},
		},
	});
	return { ns, state, plan: () => JSON.parse(ns.files[PLAN]) };
}

test("the buyer buys most expensive first, and retries one whose prerequisite came later", async () => {
	const { ns, state, plan: written } = shop({ money: 1e10, prices: { "Gen II": 3e9, "Gen I": 1e9, Small: 1e8 }, needs: { "Gen II": "Gen I" } });
	await buyerMain(ns);
	assert.deepEqual(state.owned, ["Gen I", "Gen II", "Small"]);
	const after = written();
	assert.deepEqual(after.lastBuy.augs, ["Gen I", "Gen II", "Small"]);
	assert.deepEqual(after.affordable, []);
	assert.deepEqual(new Set(after.queued), new Set(["Gen I", "Gen II", "Small"]));
});

test("the buyer spends what's left on NeuroFlux while no home upgrade is affordable", async () => {
	const { ns, state, plan: written } = shop({ money: 1e9, prices: {}, neurofluxPrice: 1e8 });
	await buyerMain(ns);
	assert.equal(state.owned.length, 3); // $100m, $217m, $469m
	assert.equal(written().lastBuy.neuroflux, 3);
});

test("the buyer leaves the cash to an affordable home upgrade instead of NeuroFlux", async () => {
	const { ns, state, plan: written } = shop({ money: 1e9, prices: {}, neurofluxPrice: 1e8, gates: { "home-ram": { needCash: 5e8 } } });
	await buyerMain(ns);
	assert.deepEqual(state.owned, []);
	assert.equal(written().lastBuy.neuroflux, 0);
	assert.ok(ns.terminal.some((line) => /home upgrade/.test(line)));
});

test("the buyer refuses a plan older than 10 minutes", async () => {
	const { ns, state } = shop({ money: 1e10, prices: { A: 1e9 }, planChanges: { checkedAt: Date.now() - 11 * 60_000 } });
	await buyerMain(ns);
	assert.deepEqual(state.owned, []);
});

// --- install-augs.js ---

/** install-augs.js with these flags and plan; records the home buyers it ran and the install. */
function installer({ flags = {}, planChanges = {}, installReturns = undefined, files = {} } = {}) {
	const ran = [];
	const world = fakeWorld({
		homeRam: 256,
		node: 4, // install-augs.js exits without the Singularity API
		files: { [PLAN]: JSON.stringify(plan({ affordable: [], queued: ["A"], ...planChanges })), ...files },
		onExec: (script, args) => { ran.push([script, ...args].join(" ")); return { exits: script !== "startup.js" }; },
		overrides: {
			flags: () => ({ force: false, "keep-cash": false, _: ["startup.js"], ...flags }),
			singularity: { installAugmentations: (after) => { ran.push(`install ${after}`); return installReturns; } },
		},
	});
	return { world, ran };
}

test("install: spends cash on home RAM then cores, then on stock access and gang equipment (kept by the install), logs the reset, then installs", async () => {
	const { world, ran } = installer();
	await installMain(world.ns);
	assert.deepEqual(ran, [
		"singularity/upgrade-home-ram.js --once --spend-all",
		"singularity/upgrade-home-cores.js --once --spend-all",
		"stocks/workers/buy-market-access.js 0 --4s",
		"gang/workers/spend-leftover.js 0",
		"install startup.js",
	]);
	assert.equal(JSON.parse(world.ns.files["data/reset-log.json"]).length, 1);
});

test("install: persistence.spendLeftover false keeps the old order (home upgrades only); --keep-cash spends nothing", async () => {
	const off = installer({ files: { "data/config.json": JSON.stringify({ persistence: { spendLeftover: false } }) } });
	await installMain(off.world.ns);
	assert.deepEqual(off.ran, ["singularity/upgrade-home-ram.js --once --spend-all", "singularity/upgrade-home-cores.js --once --spend-all", "install startup.js"]);
	const keep = installer({ flags: { "keep-cash": true } });
	await installMain(keep.world.ns);
	assert.deepEqual(keep.ran, ["install startup.js"]);
});

test("install refuses when the advice says wait, augments are affordable but unbought, or nothing is bought", async () => {
	const cases = [
		{ decision: { reset: false, reason: "wait for X" } },
		{ affordable: ["Unbought"] },
		{ queued: [] },
	];
	for (const planChanges of cases) {
		const { world, ran } = installer({ planChanges });
		await installMain(world.ns);
		assert.ok(!ran.some((line) => line.startsWith("install")), `installed with ${JSON.stringify(planChanges)}`);
		assert.ok(world.ns.terminal.some((line) => /Not installing/.test(line)));
	}
});

test("install --force skips the advice check", async () => {
	const { world, ran } = installer({ flags: { force: true }, planChanges: { decision: { reset: false, reason: "wait" } } });
	await installMain(world.ns);
	assert.ok(ran.includes("install startup.js"));
});

test("the game refuses the install (nothing bought): startup.js is started again", async () => {
	const { world } = installer({ flags: { force: true }, installReturns: false });
	await installMain(world.ns);
	assert.ok(world.names("home").includes("startup.js"));
});

// --- install-augs.js: the safeguard's freshness checks, the reset log, and what it does when something is missing ---

const MINUTE = 60_000;
const RESET_LOG = "data/reset-log.json";

/**
 * install-augs.js in a world where the plan was written `planAge` ms ago, the last install was `sinceInstall` ms ago, and the
 * planner (buy-augs.js --plan) writes `planned` (a plan's changes; null = it writes nothing).
 */
function guarded({ planAge = 0, sinceInstall = 60 * MINUTE, planned = null, planChanges = {}, flags = {}, files = {}, scriptRam = () => 2, homeRam = 256, installReturns } = {}) {
	const ran = [];
	const now = Date.now();
	const world = fakeWorld({
		homeRam, node: 4, scriptRam,
		files: { [PLAN]: JSON.stringify(plan({ affordable: [], queued: ["A"], checkedAt: now - planAge, ...planChanges })), ...files },
		onExec: (script, args, w) => {
			ran.push([script, ...args].join(" "));
			if (script === "singularity/buy-augs.js" && planned) w.ns.files[PLAN] = JSON.stringify(plan({ affordable: [], queued: ["A"], checkedAt: Date.now(), ...planned }));
			return { exits: script !== "startup.js" };
		},
		overrides: {
			flags: () => ({ force: false, "keep-cash": false, _: ["startup.js"], ...flags }),
			getResetInfo: () => ({ currentNode: 4, ownedSF: new Map(), lastAugReset: now - sinceInstall }),
			singularity: { installAugmentations: (after) => { ran.push(`install ${after}`); return installReturns; } },
		},
	});
	return { world, ran, installed: () => ran.some((line) => line.startsWith("install ")) };
}

test("install: a plan up to 5 minutes old from this run is used as it is; an older one is checked again by the planner first", async () => {
	const fresh = guarded({ planAge: 4 * MINUTE });
	await installMain(fresh.world.ns);
	assert.ok(!fresh.ran.includes("singularity/buy-augs.js --plan"));
	assert.ok(fresh.installed());
	const old = guarded({ planAge: 6 * MINUTE, planned: {} });
	await installMain(old.world.ns);
	assert.equal(old.ran[0], "singularity/buy-augs.js --plan", "the advice is re-checked before anything is spent");
	assert.ok(old.installed(), "the fresh plan still says RESET");
});

test("install: a plan from before the last install is the previous run's, however new it is", async () => {
	const { world, ran } = guarded({ planAge: MINUTE, sinceInstall: 30_000, planned: { decision: { reset: false, reason: "this run: wait" } } });
	await installMain(world.ns);
	assert.equal(ran[0], "singularity/buy-augs.js --plan");
	assert.ok(!ran.some((line) => line.startsWith("install ")), "this run's own advice says wait");
	assert.ok(world.ns.terminal.some((line) => /reset advice is WAIT: this run: wait/.test(line)));
});

test("install: no fresh plan from the planner, or no room to run it, means no install", async () => {
	const silent = guarded({ planAge: 10 * MINUTE, planned: null });
	await installMain(silent.world.ns);
	assert.ok(!silent.installed());
	assert.ok(silent.world.ns.terminal.some((line) => /didn't write a fresh data\/aug-plan\.json/.test(line)));
	const cramped = guarded({ planAge: 10 * MINUTE, planned: {}, homeRam: 16, scriptRam: (script) => (script === "singularity/buy-augs.js" ? 32 : 2) });
	await installMain(cramped.world.ns);
	assert.ok(!cramped.installed());
	assert.ok(cramped.world.ns.terminal.some((line) => /no room on home for singularity\/buy-augs\.js/.test(line)));
});

test("install: a script to run afterwards that isn't on home stops everything before any money is spent", async () => {
	const { world, ran } = guarded({ flags: { _: ["nowhere.js"] } });
	await installMain(world.ns);
	assert.deepEqual(ran, []);
	assert.ok(world.ns.terminal.some((line) => /nowhere\.js isn't on home, not installing/.test(line)));
});

test("install: a home buyer with no room is skipped with a note, and the install goes ahead", async () => {
	const { world, ran, installed } = guarded({ flags: { force: true }, homeRam: 16, scriptRam: (script) => (script === "singularity/upgrade-home-ram.js" ? 32 : 2) });
	await installMain(world.ns);
	assert.ok(!ran.includes("singularity/upgrade-home-ram.js --once --spend-all"));
	assert.ok(ran.includes("singularity/upgrade-home-cores.js --once --spend-all"));
	assert.ok(world.ns.terminal.some((line) => /No room on home for singularity\/upgrade-home-ram\.js/.test(line)));
	assert.ok(installed());
});

test("install: the reset log gets the plan's figures for this run, nothing from an older plan, and keeps the last 40 entries", async () => {
	const decision = { reset: true, push: false, reason: "value per hour fell", value: 12, rate: 3, best: { inMinutes: 30 } };
	const old = Array.from({ length: 45 }, (_, i) => ({ at: i }));
	const current = guarded({ flags: { force: true }, planAge: MINUTE, planChanges: { decision, incomeHistory: { samples: [[1, 100], [2, 250]] } }, files: { [RESET_LOG]: JSON.stringify(old) } });
	await installMain(current.world.ns);
	const log = JSON.parse(current.world.ns.files[RESET_LOG]);
	assert.equal(log.length, 40);
	assert.equal(log[0].at, 6, "the oldest are dropped");
	assert.deepEqual({ ...log.at(-1), at: 0 }, { at: 0, runMinutes: 60, bought: 1, value: 12, rate: 3, best: { inMinutes: 30 }, reason: "value per hour fell", income: 250 });
	const previous = guarded({ flags: { force: true }, planAge: MINUTE, sinceInstall: 30_000, planChanges: { decision }, files: { [RESET_LOG]: "not json" } });
	await installMain(previous.world.ns);
	const entry = JSON.parse(previous.world.ns.files[RESET_LOG]);
	assert.equal(entry.length, 1, "a broken log starts over");
	assert.deepEqual([entry[0].value, entry[0].rate, entry[0].reason, entry[0].income], [null, null, null, null], "a plan from before the last install describes another run");
});

test("install refused by the game with no script to run afterwards: it says so and starts nothing", async () => {
	const { world } = guarded({ flags: { force: true, _: [] }, installReturns: false });
	await installMain(world.ns);
	assert.ok(world.ns.terminal.some((line) => /Not installed: no augments are bought/.test(line)));
	assert.ok(!world.ns.terminal.some((line) => /Started/.test(line)));
	assert.ok(!world.names("home").includes("startup.js"));
});
