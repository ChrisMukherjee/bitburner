// utils/income-mix.js earnedTotal / earnedRate: the reset rule's income from every money source, not only hacking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { earnedTotal, earnedRate } from "/utils/income-mix.js";

const MINUTE = 60_000;

test("regression: hacknet hash sales count as income (BitNode 9 read $0/s and reset every hour or two)", () => {
	// The BitNode 9 run that showed it: 40 minutes in, $699m from hacknet, $575m contracts, almost nothing from hacking.
	const sinceInstall = { hacknet: 699e6, codingcontract: 575e6, darknet: 217e6, crime: 15e6, work: 0.8e6 };
	const total = earnedTotal(sinceInstall);
	assert.equal(total, 699e6 + 575e6 + 217e6 + 15e6 + 0.8e6, "every income source is summed");
	const { perSecond } = earnedRate({ samples: null, total, now: 40 * MINUTE, lastReset: 0 });
	assert.ok(Math.abs(perSecond - total / (40 * 60)) < 1e-6, "with no earlier check: the average since the install");
	assert.ok(perSecond > 500e3, "about $620k/s, not the $0/s the hacking-only rate gave");
});

test("stock trading and the game's total are not income; expenses and junk are ignored", () => {
	assert.equal(earnedTotal({ stock: 5e9, total: 9e9, hacking: 1e6, hacknet_expenses: -3e6, other: NaN }), 1e6,
		"stock positions already count as cash, `total` would double count, negatives are expenses");
	assert.equal(earnedTotal(null), 0);
});

test("the rate is over the recent window, so it follows growing income rather than the run's average", () => {
	// $100/s for the first hour, then $1000/s: checks every 10 minutes.
	const totalAt = (minutes) => (minutes <= 60 ? 100 * minutes * 60 : 100 * 3600 + 1000 * (minutes - 60) * 60);
	let samples = null;
	let rate = 0;
	for (let minutes = 10; minutes <= 120; minutes += 10) {
		({ perSecond: rate, samples } = earnedRate({ samples, total: totalAt(minutes), now: minutes * MINUTE, lastReset: 0 }));
	}
	assert.ok(Math.abs(rate - 1000) < 1e-6, "two hours in, the last 30 minutes earned $1000/s (the run's average is $550/s)");
	assert.ok(samples.every(([time]) => time >= 90 * MINUTE), "samples older than the window are dropped");
});

test("samples from before the install, or closer than the minimum span, fall back to the average since the install", () => {
	const old = [[-5 * MINUTE, 1e12]];
	const fromOld = earnedRate({ samples: old, total: 6e5, now: 10 * MINUTE, lastReset: 0 });
	assert.equal(fromOld.perSecond, 6e5 / 600, "a sample from the last run is ignored");
	const close = earnedRate({ samples: [[9 * MINUTE, 5e5]], total: 6e5, now: 10 * MINUTE, lastReset: 0 });
	assert.equal(close.perSecond, 6e5 / 600, "a check one minute ago is too close to measure over");
	assert.deepEqual(close.samples, [[9 * MINUTE, 5e5], [10 * MINUTE, 6e5]], "the new sample is kept");
});
