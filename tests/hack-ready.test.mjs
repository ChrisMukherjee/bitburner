// hack/ready.js: whether hacking is worth the batcher's RAM in this BitNode (hackWorth), from the saved multipliers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { hackWorth, hackIsWorthless, batcherReady, BATCH_RAM_SPLIT } from "/hack/ready.js";
import { DEFAULTS } from "/config.js";

const config = DEFAULTS;
const neutral = () => 1;
const with_ = (mults) => (name) => mults[name] ?? 1;
/** A run whose saved multipliers (tools/save-bitnode-mults.js) are `mults`, in BitNode `node`. */
const savedNs = (node, mults) => fakeNs({ files: { "data/bitnode.txt": String(node), "data/bitnode-mults.json": JSON.stringify({ node, mults }) } });

// The game's multipliers (bitburner-src v3.0.0, src/BitNode/BitNode.tsx) that hackWorth reads.
const BN = {
	2: { ServerMaxMoney: 0.08, ServerGrowthRate: 0.8 },
	3: { ScriptHackMoney: 0.2, ServerMaxMoney: 0.04, ServerGrowthRate: 0.2 },
	4: { ScriptHackMoney: 0.2, ServerMaxMoney: 0.1125 },
	8: { ScriptHackMoney: 0.3, ScriptHackMoneyGain: 0 },
	11: { ServerMaxMoney: 0.01, ServerGrowthRate: 0.2, ServerWeakenRate: 2 },
};

test("every multiplier at 1 is worth 1 (the yardstick)", () => {
	assert.ok(Math.abs(hackWorth(neutral) - 1) < 1e-12);
});

test("game: the batch RAM split matches the game's thread costs, times and security for the batcher's usual targets", () => {
	// v3.0.0 Hacking.ts / grow.ts: steal per hack thread, growth per grow thread, 1.7GB hack and 1.75GB grow/weaken threads,
	// hack:grow:weaken time 1:3.2:4, security 0.002 (hack) / 0.004 (grow) per thread, 0.05 per weaken thread.
	const split = ({ req, growth, minSec }, level, steal) => {
		const perHack = ((100 - minSec) / 100) * ((level - (req - 1)) / level) / 240;
		const hack = steal / perHack;
		const grow = -Math.log(1 - steal) / (Math.min(Math.log1p(0.03 / minSec), Math.log(1.0035)) * growth / 100);
		const H = 1.7 * hack, G = 1.75 * grow * 3.2, W = 1.75 * ((0.002 * hack + 0.004 * grow) / 0.05) * 4;
		return { hack: H / (H + G + W), grow: G / (H + G + W), weaken: W / (H + G + W) };
	};
	const targets = [{ req: 300, growth: 50, minSec: 14 }, { req: 500, growth: 50, minSec: 17 }, { req: 100, growth: 35, minSec: 7 }];
	const range = { hack: [1, 0], grow: [1, 0], weaken: [1, 0] };
	for (const level of [800, 1500, 3000]) for (const steal of [0.25, 0.5, 0.75]) for (const target of targets) {
		for (const [kind, share] of Object.entries(split(target, level, steal))) {
			range[kind] = [Math.min(range[kind][0], share), Math.max(range[kind][1], share)];
		}
	}
	for (const [kind, [low, high]] of Object.entries(range)) {
		assert.ok(BATCH_RAM_SPLIT[kind] >= low && BATCH_RAM_SPLIT[kind] <= high,
			`${kind} share ${BATCH_RAM_SPLIT[kind]} lies within what the formulas give (${low.toFixed(3)}-${high.toFixed(3)})`);
	}
	const total = Object.values(BATCH_RAM_SPLIT).reduce((a, b) => a + b, 0);
	assert.ok(Math.abs(total - 1) < 1e-9, "the shares add up to the whole batch");
});

test("each multiplier lowers the worth on its own, and a zero stops hacking", () => {
	for (const name of ["ServerMaxMoney", "ScriptHackMoneyGain", "ScriptHackMoney", "ServerGrowthRate", "ServerWeakenRate"]) {
		assert.ok(hackWorth(with_({ [name]: 0.5 })) < 1, `${name} 0.5 is worth less than neutral`);
		assert.equal(hackWorth(with_({ [name]: 0 })), 0, `${name} 0 means no money from hacking`);
	}
});

test("server max money and hack gain scale the worth directly; thread multipliers by their share of the RAM", () => {
	assert.ok(Math.abs(hackWorth(with_({ ServerMaxMoney: 0.04 })) - 0.04) < 1e-12, "the pot is 4% of the usual");
	// Hack threads are a small share of a batch, so cutting what each steals costs far less than cutting the growth.
	const hackCut = hackWorth(with_({ ScriptHackMoney: 0.2 }));
	const growCut = hackWorth(with_({ ServerGrowthRate: 0.2 }));
	assert.ok(Math.abs(hackCut - 1 / (BATCH_RAM_SPLIT.hack / 0.2 + BATCH_RAM_SPLIT.grow + BATCH_RAM_SPLIT.weaken)) < 1e-12);
	assert.ok(hackCut > growCut, `hack 0.2 (${hackCut}) costs less than growth 0.2 (${growCut})`);
});

test("regression: BitNode 3 hacking (max money 0.04, growth 0.2, hack money 0.2) counts as worthless; the old product said 0.2", () => {
	const worth = hackWorth(with_(BN[3]));
	assert.ok(worth < 0.01, `about 0.9% of the usual per GB, got ${worth}`);
	assert.equal(hackIsWorthless(savedNs(3, BN[3]), config), true, "startup leaves the batcher out");
});

test("regression: BitNode 11 (max money 0.01, growth 0.2) counts as worthless; the old product ignored both", () => {
	assert.equal(hackIsWorthless(savedNs(11, BN[11]), config), true);
});

test("choice: BitNodes 2 and 4 keep hacking at the default minWorth, BitNode 8 does not", () => {
	assert.equal(hackIsWorthless(savedNs(2, BN[2]), config), false, `BitNode 2 worth ${hackWorth(with_(BN[2]))}`);
	assert.equal(hackIsWorthless(savedNs(4, BN[4]), config), false, `BitNode 4 worth ${hackWorth(with_(BN[4]))}`);
	assert.equal(hackIsWorthless(savedNs(8, BN[8]), config), true, "no money reaches the player in BitNode 8");
});

test("unknown multipliers never count as worthless, and the kill switch keeps the batcher", () => {
	assert.equal(hackIsWorthless(fakeNs(), config), false, "no saved file: assume hacking pays");
	const off = { ...config, hackWorth: { ...config.hackWorth, enabled: false } };
	assert.equal(hackIsWorthless(savedNs(3, BN[3]), off), false);
	const forced = { ...config, mechanicGates: { ...config.mechanicGates, force: ["hack/batcher.js"] } };
	assert.equal(hackIsWorthless(savedNs(3, BN[3]), forced), false);
});

test("batcherReady: leaves the batcher out where hacking is worthless, says so once, and starts it where it pays", () => {
	const ns = savedNs(3, BN[3]);
	assert.equal(batcherReady(ns, config), false, "BitNode 3: not started");
	assert.equal(batcherReady(ns, config), false);
	assert.equal(ns.terminal.length, 1, "the reason is printed once");
	assert.match(ns.terminal[0], /0\.87% of the usual per GB/, "with the worth as a percentage");
	assert.equal(batcherReady(savedNs(4, BN[4]), config), true, "BitNode 4: started");
	// Exactly at the threshold counts as worth it.
	const atMin = { ...config, hackWorth: { ...config.hackWorth, minWorth: hackWorth(with_(BN[4])) } };
	assert.equal(batcherReady(savedNs(4, BN[4]), atMin), true);
});

test("batcherReady: overrides start the batcher whatever the multipliers say", () => {
	for (const override of [
		{ hackWorth: { ...config.hackWorth, enabled: false } },
		{ mechanicGates: { ...config.mechanicGates, enabled: false } },
		{ mechanicGates: { ...config.mechanicGates, force: ["hack/batcher.js"] } },
	]) {
		assert.equal(batcherReady(savedNs(3, BN[3]), { ...config, ...override }), true, JSON.stringify(override));
	}
});
