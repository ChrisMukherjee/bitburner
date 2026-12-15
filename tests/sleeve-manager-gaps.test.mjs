// sleeves/sleeve-manager.js: the summary lines, the karma-rate smoothing, the Bladeburner contract-count reading and the
// crime-stats gate, each at its boundary (written from `npm run mutate -- sleeves/sleeve-manager.js`: the flips no other test noticed).
// The clock is frozen so ages are exact.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { sleeveWorld } from "./support/fake-sleeves.mjs";
import { DEFAULTS } from "/config.js";
import { pickCashCrime } from "/sleeves/plan.js";
import { main as manage } from "/sleeves/sleeve-manager.js";

const NOW = 2_000_000_000_000;
const HOUR = 3.6e6;
const rule = DEFAULTS.sleeves;
const run = async (setup, body) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	try { return await body(setup()); } finally { mock.timers.reset(); }
};

// --- the summary's first line ---

test("manager: the summary counts each role, not the sleeves that are not on it", async () => {
	await run(() => sleeveWorld({ sleeves: [{ shock: 90 }, fit, fit] }), async (sim) => {
		await manage(sim.ns);
		assert.match(sim.ns.portJson(40).lines[0], /^3 sleeves: 1 recover, 2 cash$/, "one recovering, two on cash crime");
	});
});

// --- karma: the rate smoothing (the gang invite wants karma, so sleeves go on Homicide) ---

const fit = { skills: { strength: 300, defense: 300, dexterity: 300, agility: 300 } };
const invite = { time: NOW, applies: true, crime: "Homicide", gain: "karma", gym: 0 };
/** One manager pass with the karma sleeves of `sleeves`, a previous summary's karma reading `prev` and the player's karma now. */
const karmaPass = async ({ prev, karma, sleeves = [fit, fit], ports = {} }) => run(
	() => sleeveWorld({ node: 10, sleeves, ports: { 30: invite, ...(prev ? { 40: { time: NOW, title: "Sleeves", lines: [], karma: prev } } : {}), ...ports }, overrides: { getPlayer: () => ({ money: 0, factions: [], jobs: {}, karma }) } }),
	async (sim) => { await manage(sim.ns); return sim.ns.portJson(40); },
);
const rateOf = async (options) => (await karmaPass(options)).karma.rate;
const reading = (extra) => ({ time: NOW - 0.25 * HOUR, value: -1000, sleeves: 2, rate: 0, ...extra });

test("karma rate: no earlier reading, or one with no sleeves on karma, keeps the earlier rate (0 when none)", async () => {
	assert.equal(await rateOf({ karma: -1100 }), 0, "nothing posted before");
	assert.equal(await rateOf({ karma: -1100, prev: reading({ sleeves: 0, rate: 7 }) }), 7, "sleeves were not on karma: no measurement, the rate is kept (not 1/0)");
});

test("karma rate: the first measurement is the karma lowered per sleeve-hour", async () => {
	assert.equal(await rateOf({ karma: -1100, prev: reading() }), 100 / 0.25 / 2, "100 karma in a quarter hour over 2 sleeves");
});

test("karma rate: a later measurement is averaged with the earlier rate", async () => {
	assert.equal(await rateOf({ karma: -1100, prev: reading({ rate: 100 }) }), (100 + 100 / 0.25 / 2) / 2);
	assert.equal(await rateOf({ karma: -1100, prev: reading({ rate: 0 }) }), 100 / 0.25 / 2, "a rate of 0 is no reading: not halved");
});

test("karma rate: readings with no time passed, over half an hour old, or with no karma gained keep the earlier rate", async () => {
	const kept = (prev, karma = -1100) => rateOf({ karma, prev: reading({ rate: 50, ...prev }) });
	assert.equal(await kept({ time: NOW }), 50, "no time passed");
	assert.equal(await kept({ time: NOW - 0.5 * HOUR }), (50 + 100 / 0.5 / 2) / 2, "exactly half an hour is still a measurement");
	assert.equal(await kept({ time: NOW - 0.5 * HOUR - 1 }), 50, "older than half an hour (the manager was off)");
	assert.equal(await kept({}, -1000), 50, "no karma gained");
	assert.equal(await kept({}, -900), 50, "karma went up: not a measurement");
});

test("karma line: sleeves on karma with a rate get hours to go; without sleeves or without a rate there is no line", async () => {
	const summary = await karmaPass({ karma: -1100, prev: reading({ rate: 100 }), sleeves: [fit, fit] });
	const line = summary.lines.find((text) => text.startsWith("karma:"));
	const rate = summary.karma.rate;
	assert.ok(line, "the karma line is there");
	assert.equal(summary.karma.sleeves, summary.roles.filter((role) => role === "karma").length);
	assert.equal(summary.karma.sleeves, 2, "both sleeves on karma");
	assert.equal(line, `karma: 52900 to go, about ${Math.round(rate)} an hour per sleeve (${Math.round(52_900 / (rate * 2) * 10) / 10} hours at 2 sleeves)`, "54,000 karma needed, 1,100 of it done");
	const noRate = await karmaPass({ karma: -1100 });
	assert.ok(!noRate.lines.some((text) => text.startsWith("karma:")), "no rate measured yet: no estimate");
	const none = await karmaPass({ karma: -1100, prev: reading({ rate: 100 }), ports: { 30: { ...invite, applies: false } } });
	assert.ok(!none.lines.some((text) => text.startsWith("karma:")), "nobody on karma: no line even with a rate");
});

test("karma post: `sleeves` counts the sleeves on karma, not the others", async () => {
	const summary = await karmaPass({ karma: -1100, prev: reading({ rate: 100 }), sleeves: [{ shock: 90 }, fit, fit] });
	assert.equal(summary.roles.length, 3);
	assert.equal(summary.roles.filter((role) => role === "karma").length, 2, "two sleeves are on karma");
	assert.equal(summary.karma.sleeves, 2, "the recovering sleeve is not counted");
});

// --- Bladeburner contract counts (bb-pass.js's reading on port 36) ---

const names = rule.bladeburner.contracts;
const bbPost = (actions) => ({ 36: { state: "run", stateTime: NOW, time: NOW, freeShare: 0, actions } });
/** Sleeves taking on contracts in one pass, with `rows` read at `age` ms ago. */
const onContracts = async (rows, age = 0, count = 6) => run(
	() => sleeveWorld({ node: 10, sleeves: Array.from({ length: count }, () => fit), ports: bbPost({ t: NOW - age, rows }) }),
	async (sim) => { await manage(sim.ns); return sim.ns.portJson(40).roles.filter((role) => role === "bladeburner").length; },
);
const contractRows = (counts) => names.map((name, at) => ({ type: "Contracts", name, count: counts[at] ?? 0 }));

test("contract counts: only the Contracts rows count, and only whole counts, so no more sleeves than contracts left", async () => {
	assert.equal(await onContracts(contractRows([2, 1, 0])), 3, "2 + 1 + 0 contracts left: three sleeves");
	assert.equal(await onContracts([...contractRows([1, 0, 0]), { type: "Operations", name: names[1], count: 5 }, { type: "Operations", name: "Assassination", count: 9 }]), 1, "an Operation of the same name is not a contract");
	assert.equal(await onContracts(contractRows([0, 0, 0])), 0, "none left: nobody is sent to be refused");
});

test("contract counts: a reading is used up to 15 minutes old; an older one is ignored (every sleeve is tried)", async () => {
	const none = contractRows([0, 0, 0]);
	assert.equal(await onContracts(none, 15 * 60_000), 0, "exactly 15 minutes old is still a reading");
	assert.ok(await onContracts(none, 15 * 60_000 + 1) > 0, "older: the planner tries the sleeves and the game's refusal decides");
	assert.ok(await onContracts(none, 0) < await onContracts(none, 20 * 60_000), "a stale zero is not believed");
});

// --- the game's crime stats (need the Singularity API, asked for only where it is cheap) ---

const stats = { Shoplift: { difficulty: 0.05, time: 2000, money: 15e3, weights: { dexterity: 1, agility: 1 } }, Homicide: { difficulty: 1, time: 3000, money: 45e3, weights: { strength: 2, defense: 2, dexterity: 0.5, agility: 0.5 } } };
/** Crime of a lone sleeve of `skills` and how many crime stats the game was asked for, by Source-File 4 level. */
const withSF4 = async (level, extra = {}) => run(
	() => sleeveWorld({ node: 10, sourceFiles: level ? [[4, level]] : [], sleeves: [{ skills: { strength: 60, defense: 60, dexterity: 60, agility: 60 } }], ...extra }),
	async (sim) => { await manage(sim.ns); return { asked: sim.ns.called("singularity.getCrimeStats").length, crime: sim.calls("setToCommitCrime")[0]?.[1], sim }; },
);

test("crime stats: asked for with Source-File 4 at level 2 or 3 (RAM x4 or x1), and then they decide the crime in the same pass", async () => {
	for (const level of [2, 3]) {
		const { asked, crime } = await withSF4(level);
		assert.equal(asked, 2, `SF4.${level}: one call per crime`);
		const person = { skills: { strength: 60, defense: 60, dexterity: 60, agility: 60 }, mults: { crime_success: 1 } };
		const withStats = pickCashCrime(person, { Shoplift: { ...stats.Shoplift }, Homicide: stats.Homicide }, rule.crimeLadder, rule.minCrimeChance).crime;
		const ladder = pickCashCrime(person, null, rule.crimeLadder, rule.minCrimeChance).crime;
		assert.notEqual(withStats, ladder, "the fixture tells the two sources apart");
		assert.equal(crime, withStats, "the pass used the stats it just read, not the ladder");
	}
});

test("crime stats: with Source-File 4 at level 1 (RAM x16) or none, the Singularity API is not touched and the ladder decides", async () => {
	for (const level of [0, 1]) {
		const { asked, crime } = await withSF4(level);
		assert.equal(asked, 0, `SF4 level ${level}: no Singularity calls`);
		assert.equal(crime, pickCashCrime({ skills: { strength: 60, defense: 60, dexterity: 60, agility: 60 }, mults: { crime_success: 1 } }, null, rule.crimeLadder, rule.minCrimeChance).crime);
	}
});

test("crime stats: a worker with no room to start gives no stats, and the pass falls back to the ladder without hanging", async () => {
	const { asked, crime } = await withSF4(3, { scriptRam: (script) => (script.includes("crime-stats") ? 1e6 : 2) });
	assert.equal(asked, 0);
	assert.ok(crime, "a crime is still chosen");
});
