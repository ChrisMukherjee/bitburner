// utils/income.js and utils/spending.js: the income rate every spender reads, and the budget and stage policy the hacknet and
// pserv managers spend by.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { INCOME_RATE_PORT, postIncomeRate, readIncomeRate } from "/utils/income.js";
import { getBudget, createPolicyTracker, formatMoney } from "/utils/spending.js";

const NOW = 1_700_000_000_000;

function at(fn) {
	const real = Date.now;
	Date.now = () => NOW;
	try { return fn(); } finally { Date.now = real; }
}

/** An ns whose port 24 holds `posted` as an object (as the game's ports do) and whose running scripts earn `scripts` $/s. */
function incomeNs(posted, scripts = 0, extra = {}) {
	return fakeNs({
		overrides: {
			getTotalScriptIncome: () => [scripts, 0],
			peek: (port) => (port === INCOME_RATE_PORT && posted !== undefined ? posted : "NULL PORT DATA"),
			...extra,
		},
	});
}

test("the batcher's posted rate is used while fresh and larger than what running scripts earn", () => {
	const post = { perSecond: 5e6, windowMs: 60_000, time: NOW - 1000 };
	assert.deepEqual(at(() => readIncomeRate(incomeNs(post, 1e3))), { perSecond: 5e6, source: "batcher" });
	assert.deepEqual(at(() => readIncomeRate(incomeNs(post, 9e6))), { perSecond: 9e6, source: "running scripts" },
		"long-running hack scripts earning more still count");
});

test("a batcher post older than maxAgeMs, a missing one or a broken one falls back to the running scripts' income", () => {
	const old = (age) => ({ perSecond: 5e6, windowMs: 60_000, time: NOW - age });
	assert.equal(at(() => readIncomeRate(incomeNs(old(120_000), 10))).source, "batcher", "exactly the default 2 minutes is still fresh");
	assert.deepEqual(at(() => readIncomeRate(incomeNs(old(120_001), 10))), { perSecond: 10, source: "running scripts" });
	assert.equal(at(() => readIncomeRate(incomeNs(old(30_000), 10), 10_000)).source, "running scripts", "a caller's own maxAgeMs");
	assert.equal(at(() => readIncomeRate(incomeNs(undefined, 10))).source, "running scripts", "nothing posted");
	assert.equal(at(() => readIncomeRate(incomeNs({ perSecond: NaN, time: NOW }, 10))).source, "running scripts", "a NaN rate is no reading");
	assert.equal(at(() => readIncomeRate(incomeNs("5000000", 10))).source, "running scripts", "text is not a post");
});

test("postIncomeRate replaces the port's reading with one stamped now", () => {
	const ns = fakeNs();
	at(() => postIncomeRate(ns, 1234, 60_000));
	at(() => postIncomeRate(ns, 5678, 60_000));
	assert.deepEqual(ns.portJson(INCOME_RATE_PORT), { perSecond: 5678, windowMs: 60_000, time: NOW });
	assert.equal(ns.called("clearPort").length, 2, "cleared before each write, so readers never see an old rate");
});

test("getBudget is the smaller of the cash share and the cash above the reserve, never negative", () => {
	const cash = (money) => fakeNs({ overrides: { getPlayer: () => ({ money }) } });
	const policy = { reserve: 1e6, maxFraction: 0.25 };
	assert.equal(getBudget(cash(100e6), policy), 100e6 * policy.maxFraction, "rich: the share limits");
	assert.equal(getBudget(cash(1.2e6), policy), 1.2e6 - policy.reserve, "near the reserve: the reserve limits");
	assert.equal(getBudget(cash(0.5e6), policy), 0, "under the reserve: nothing, not a negative budget");
	assert.throws(() => getBudget(cash(1e6), { reserve: -1, maxFraction: 0.5 }), /Bad spending policy/);
	assert.throws(() => getBudget(cash(1e6), { reserve: 0, maxFraction: 0 }), /Bad spending policy/);
	assert.throws(() => getBudget(cash(1e6), { reserve: 0, maxFraction: 1.5 }), /Bad spending policy/);
	assert.equal(getBudget(cash(1e6), { reserve: 0, maxFraction: 1 }), 1e6, "maxFraction 1 is allowed: spend it all");
});

const STAGES = [
	{ name: "start", minIncome: 0, reserve: 0, maxFraction: 1 },
	{ name: "mid", minIncome: 1e3, reserve: 1e6, maxFraction: 0.5 },
	{ name: "late", minIncome: 1e6, reserve: 1e9, maxFraction: 0.1 },
];

test("the stage tracker climbs as income grows, can skip stages, and never goes back down within a run", () => {
	let income = 0;
	const ns = incomeNs(undefined, 0, { getTotalScriptIncome: () => [income, 0] });
	const policy = createPolicyTracker(STAGES);
	assert.equal(policy(ns).name, "start");
	income = STAGES[1].minIncome - 1;
	assert.equal(policy(ns).name, "start", "just under a stage's minIncome is not enough");
	income = STAGES[1].minIncome;
	assert.equal(policy(ns).name, "mid", "exactly minIncome reaches it");
	income = 0;
	assert.equal(policy(ns).name, "mid", "a dip (a batch restart) does not loosen spending again");
	assert.equal(createPolicyTracker(STAGES)(incomeNs(undefined, 5e9)).name, "late", "a jump in income skips straight to the stage it reaches");
});

test("the stage tracker rejects stages that don't start at 0 or aren't sorted, and bad policies in them", () => {
	assert.throws(() => createPolicyTracker([{ ...STAGES[1] }]), /start at minIncome 0/);
	assert.throws(() => createPolicyTracker([STAGES[0], STAGES[2], STAGES[1]]), /sorted ascending/);
	assert.throws(() => createPolicyTracker([STAGES[0], { ...STAGES[1], minIncome: 0 }]), /sorted ascending/, "two stages at the same income");
	assert.throws(() => createPolicyTracker([{ ...STAGES[0], maxFraction: 2 }]), /Bad spending policy/);
});

test("formatMoney is the game's number format with a dollar sign", () => {
	assert.equal(formatMoney(fakeNs(), 1.5e6), "$" + fakeNs().format.number(1.5e6));
});
