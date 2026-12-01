// singularity/buy-programs.js: the buying order (the darknet program moves up once home can run the darknet)
// and a pass of the buyer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { loadConfig } from "/utils/config.js";
import { programOrder, main } from "/singularity/buy-programs.js";

const names = (list) => list.map((program) => program.name);
const DEFAULT_ORDER = ["BruteSSH.exe", "FTPCrack.exe", "relaySMTP.exe", "HTTPWorm.exe", "SQLInject.exe", "DarkscapeNavigator.exe", "Formulas.exe"];
const EARLY_DARKNET = ["BruteSSH.exe", "FTPCrack.exe", "relaySMTP.exe", "HTTPWorm.exe", "DarkscapeNavigator.exe", "SQLInject.exe", "Formulas.exe"];
const settings = loadConfig(fakeNs());

test("small home: port openers first, the darknet program after them", () => {
	assert.deepEqual(names(programOrder(64, settings)), DEFAULT_ORDER);
});

test("home as big as the darknet stage: the darknet program comes before SQLInject", () => {
	const mid = settings.startupStages.mid;
	assert.deepEqual(names(programOrder(mid, settings)), EARLY_DARKNET);
	assert.deepEqual(names(programOrder(mid / 2, settings)), DEFAULT_ORDER);
});

test("the threshold can be set, and a huge one keeps the old order", () => {
	assert.deepEqual(names(programOrder(32, { programs: { darknetFirstHomeRam: 32 } })), EARLY_DARKNET);
	assert.deepEqual(names(programOrder(4096, { programs: { darknetFirstHomeRam: 1e9 } })), DEFAULT_ORDER);
});

test("without any settings the old order stays", () => {
	assert.deepEqual(names(programOrder(4096, {})), DEFAULT_ORDER);
});

/** A game where TOR is owned and the programs in `owned` are on home; programs cost their darkweb price. */
function buyerNs({ money, homeRam, owned }) {
	const files = new Set(owned);
	const costs = { "BruteSSH.exe": 500e3, "FTPCrack.exe": 1.5e6, "relaySMTP.exe": 5e6, "HTTPWorm.exe": 30e6, "SQLInject.exe": 250e6, "DarkscapeNavigator.exe": 50e6, "Formulas.exe": 5e9 };
	const ns = fakeNs({
		money,
		overrides: {
			getServerMaxRam: () => homeRam,
			hasTorRouter: () => true,
			fileExists: (name) => files.has(name),
			singularity: {
				getDarkwebProgramCost: (name) => costs[name],
				purchaseProgram: (name) => { if (costs[name] > money) return false; money -= costs[name]; files.add(name); return true; },
			},
		},
	});
	return ns;
}
const FIRST_FOUR = ["BruteSSH.exe", "FTPCrack.exe", "relaySMTP.exe", "HTTPWorm.exe"];

test("big home with $70m: buys the darknet program, not SQLInject", async () => {
	const ns = buyerNs({ money: 70e6, homeRam: 128, owned: FIRST_FOUR });
	await main(Object.assign(ns, { flags: () => ({ once: true }) }));
	assert.deepEqual(ns.called("singularity.purchaseProgram"), [["DarkscapeNavigator.exe"]]);
});

test("small home with $70m: waits for SQLInject and buys nothing", async () => {
	const ns = buyerNs({ money: 70e6, homeRam: 32, owned: FIRST_FOUR });
	await main(Object.assign(ns, { flags: () => ({ once: true }) }));
	assert.equal(ns.called("singularity.purchaseProgram").length, 0);
});

// --- main: TOR, refusals, programs the darkweb doesn't sell, the note for startup.js, the waiting line ---

const PRICES = { "BruteSSH.exe": 500e3, "FTPCrack.exe": 1.5e6, "relaySMTP.exe": 5e6, "HTTPWorm.exe": 30e6, "SQLInject.exe": 250e6, "DarkscapeNavigator.exe": 50e6, "Formulas.exe": 5e9 };
const TOR = 200e3;
class Stop extends Error {}

/** A game with or without TOR; `prices` overrides the darkweb (-1 = not sold, "throw" = the call fails); `refuse` lists purchases the game turns down. */
function shopNs({ money, tor = false, owned = [], prices = {}, refuse = [], sleeps = 0 }) {
	const files = new Set(owned);
	let hasTor = tor;
	let slept = 0;
	const price = (name) => {
		if (!hasTor) return -1;
		const value = prices[name] ?? PRICES[name];
		if (value === "throw") throw new Error("unknown program");
		return value;
	};
	const ns = fakeNs({
		money,
		overrides: {
			flags: () => ({ once: sleeps === 0 }),
			getServerMaxRam: () => 32,
			hasTorRouter: () => hasTor,
			fileExists: (name) => files.has(name),
			sleep: async () => { if (++slept > sleeps) throw new Stop(); },
			singularity: {
				purchaseTor: () => { if (money < TOR) return false; money -= TOR; hasTor = true; return true; },
				getDarkwebProgramCost: price,
				purchaseProgram: (name) => {
					if (refuse.includes(name) || price(name) > money) return false;
					money -= price(name);
					files.add(name);
					return true;
				},
			},
		},
	});
	return ns;
}
const gate = (ns) => JSON.parse(ns.ports[33]).programs;
const run = async (ns) => { try { await main(ns); } catch (error) { if (!(error instanceof Stop)) throw error; } };

test("no TOR and too little for TOR plus the first program: nothing is bought, and startup.js is told the cash that takes", async () => {
	const ns = shopNs({ money: TOR + PRICES["BruteSSH.exe"] - 1 });
	await run(ns);
	assert.equal(ns.called("singularity.purchaseTor").length, 0, "TOR alone does nothing");
	assert.equal(gate(ns).needCash, TOR + PRICES["BruteSSH.exe"]);
	assert.match(ns.logs.join("\n"), /waiting: TOR router \+ BruteSSH\.exe need/);
});

test("exactly enough for TOR plus the first program: both are bought in the same pass", async () => {
	const ns = shopNs({ money: TOR + PRICES["BruteSSH.exe"] });
	await run(ns);
	assert.equal(ns.called("singularity.purchaseTor").length, 1);
	assert.deepEqual(ns.called("singularity.purchaseProgram"), [["BruteSSH.exe"]]);
	assert.equal(gate(ns).needCash, PRICES["FTPCrack.exe"], "next: FTPCrack.exe at its full price (maxFraction 1)");
});

test("the next purchase's cash need is its price over its maxFraction", async () => {
	const ns = shopNs({ money: 1e6, tor: true, owned: ["BruteSSH.exe", "FTPCrack.exe", "relaySMTP.exe"] });
	await run(ns);
	assert.equal(gate(ns).needCash, PRICES["HTTPWorm.exe"] / 0.9, "HTTPWorm.exe may take 90% of cash");
});

test("a purchase the game refuses although affordable stops the pass and asks for a little more cash", async () => {
	const ns = shopNs({ money: 10e6, tor: true, refuse: ["BruteSSH.exe"] });
	await run(ns);
	assert.deepEqual(ns.called("singularity.purchaseProgram"), [["BruteSSH.exe"]], "nothing cheaper jumps the queue");
	assert.equal(gate(ns).needCash, 10e6 + 1);
	assert.equal(ns.toasts.length, 0, "no 'bought' note for a refusal");
});

test("a program the darkweb doesn't sell (price -1 or the call fails) is skipped; when only those are left the note says done", async () => {
	const ns = shopNs({ money: 10e6, tor: true, prices: { "BruteSSH.exe": -1, "FTPCrack.exe": "throw" } });
	await run(ns);
	assert.deepEqual(ns.called("singularity.purchaseProgram"), [["relaySMTP.exe"]]);
	const rest = Object.keys(PRICES).filter((name) => name !== "BruteSSH.exe");
	const done = shopNs({ money: 1e12, tor: true, owned: rest, prices: { "BruteSSH.exe": -1 } });
	await run(done);
	assert.equal(gate(done).done, true, "nothing left it can buy");
});

test("everything owned: it says so, tells startup.js it is done, and exits", async () => {
	const ns = shopNs({ money: 0, tor: true, owned: Object.keys(PRICES), sleeps: 5 });
	await run(ns);
	assert.equal(gate(ns).done, true);
	assert.match(ns.logs.join("\n"), /everything owned, exiting/);
	assert.equal(ns.called("sleep").length, 0, "it doesn't loop");
});

test("running on, the same waiting line is printed once, not every pass", async () => {
	const noTor = shopNs({ money: 0, sleeps: 3 });
	await run(noTor);
	assert.equal(noTor.logs.filter((line) => /waiting: TOR router/.test(line)).length, 1);
	const withTor = shopNs({ money: 0, tor: true, sleeps: 3 });
	await run(withTor);
	assert.equal(withTor.logs.filter((line) => /waiting: BruteSSH\.exe costs/.test(line)).length, 1);
});
