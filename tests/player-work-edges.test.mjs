// singularity/player-work.js edges that `npm run mutate -- singularity/player-work.js` found no test noticing: when the graft scan and the
// training options are asked again, the work step's choices between the gang invite, the crime-faction invite, a class, a crime and a
// faction already running (what is stopped, what is left alone, what is not restarted), the training line's stat list, and the
// city plan print. The pass-by-pass ones run main in tests/support/fake-player.mjs; the rest call workStep and its steps directly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { playerSim } from "./support/fake-player.mjs";
import { COMBAT_CRIMES } from "/utils/training.js";
import { GYM_STATS } from "/utils/gyms.js";
import { DEFAULTS } from "/config.js";
import { main, workStep, trainStep, factionWorkStep } from "/singularity/player-work.js";

const NO_COMPANY = { companyWork: { companies: [] } };
const GRAFT_SCAN = "singularity/workers/graft-scan.js";
const TRAIN_OPTIONS = "singularity/workers/train-options.js";
const STATE_PORT = 35;
const runs = (sim, script) => sim.helpers.filter((helper) => helper.script === script).length;

// --- When the helpers are asked again (main, pass by pass) ---

test("a graft that ends makes the next pass scan again at once, and only that pass (not every pass after it)", async () => {
	const sim = playerSim({
		hacking: 100, node: 10, config: NO_COMPANY,
		helperReplies: { [GRAFT_SCAN]: { port: 46, data: { candidates: [], plannedCost: 0 } } },
	});
	await sim.passes(main, 1);
	assert.equal(runs(sim, GRAFT_SCAN), 1, "the first pass scans");
	sim.work = { type: "GRAFTING", augmentation: "Cranium" };
	await sim.passes(main, 1);
	assert.equal(runs(sim, GRAFT_SCAN), 1, "no scan while the graft runs");
	sim.work = null;
	await sim.passes(main, 1);
	assert.equal(runs(sim, GRAFT_SCAN), 2, "the graft ended: scan now, the augmentations and cash changed");
	await sim.passes(main, 1);
	assert.equal(runs(sim, GRAFT_SCAN), 2, "a minute later the scan is not due again (refreshMs)");
});

/** Helper runs of the training options in one pass, with a state the previous pass left (ages in ms before now; null = none). */
async function trainOptionRuns({ needed, infoAge = null, config = {} }) {
	const sim = playerSim({
		hacking: 100, config: { ...NO_COMPANY, ...config },
		helperReplies: { [TRAIN_OPTIONS]: { port: 47, data: { chances: {}, gymMult: 1 } } },
	});
	const saved = { resetAt: 0 };
	if (needed !== null) saved.trainNeededAt = sim.now - needed;
	if (infoAge !== null) saved.trainInfo = { time: sim.now - infoAge, chances: {}, gymMult: 1 };
	sim.ns.writePort(STATE_PORT, JSON.stringify(saved));
	await sim.passes(main, 1);
	return runs(sim, TRAIN_OPTIONS);
}

test("training options: asked while a pass wanted a combat stat trained in the last few minutes, and not once the post is fresh", async () => {
	assert.equal(await trainOptionRuns({ needed: 60_000 }), 1, "wanted a minute ago, nothing posted yet: ask");
	assert.equal(await trainOptionRuns({ needed: 60_000, infoAge: 3 * 60_000 }), 1, "the post is older than trainRefreshMs (2 min): ask again");
	assert.equal(await trainOptionRuns({ needed: 60_000, infoAge: 30_000 }), 0, "the post is fresh: nothing to refresh");
});

test("training options: not asked when no pass wanted training lately (a stale wish, or none), or with combatTraining.enabled false", async () => {
	assert.equal(await trainOptionRuns({ needed: null }), 0, "no stat was ever short this run: the helper would be a wasted 17GB");
	assert.equal(await trainOptionRuns({ needed: 11 * 60_000 }), 0, "wanted 11 minutes ago, past trainInfoMaxMs");
	assert.equal(await trainOptionRuns({ needed: 60_000, config: { combatTraining: { enabled: false } } }), 0, "the kill switch keeps the gym only");
});

// --- The city plan print (--plan) ---

test("--plan marks the first group that still sells something wanted as [next], not the first one that sells nothing", async () => {
	const groups = DEFAULTS.cities.groups;
	const index = groups.findIndex((group) => group.includes("Chongqing"));
	assert.ok(index > 0, "the fixture needs Chongqing in a later group");
	const sim = playerSim({ cityNeeds: { Chongqing: ["Neuregen Gene Modification"] }, flags: { plan: true } });
	await sim.passes(main, 1);
	const rows = sim.ns.terminal.filter((line) => /^\s+\d+\./.test(line));
	assert.equal(rows.length, groups.length);
	rows.forEach((row, at) => assert.equal(row.includes("[next]"), at === index, `group ${at + 1}: ${row}`));
	assert.match(rows[index], /Chongqing: Neuregen Gene Modification/);
});

// --- factionWorkStep ---

test("faction work: starts the best kind with no work running, keeps the kind already running, and replaces another faction's work or a worse kind", () => {
	const make = () => fakeNs({
		overrides: {
			getResetInfo: () => ({ currentNode: 1, ownedSF: new Map(), ownedAugs: new Map(), lastAugReset: 0 }),
			singularity: { workForFaction: () => true },
		},
	});
	const player = { skills: { hacking: 500, strength: 1, defense: 1, dexterity: 1, agility: 1, charisma: 1 } };
	const state = () => ({ config: { factionWork: { workType: "auto" } }, focus: true });

	const idle = make();
	assert.equal(factionWorkStep(idle, state(), player, null, "CyberSec"), "hacking", "nothing running: CyberSec only offers hacking");
	assert.deepEqual(idle.called("singularity.workForFaction"), [["CyberSec", "hacking", true]]);

	const running = make();
	const current = { type: "FACTION", factionName: "CyberSec", factionWorkType: "hacking" };
	assert.equal(factionWorkStep(running, state(), player, current, "CyberSec"), "");
	assert.equal(running.called("singularity.workForFaction").length, 0, "the same work is not restarted");

	// A faction's running work of a worse kind is switched to the best one (here the configured kind)
	const worse = make();
	const fixed = { config: { factionWork: { workType: "security" } }, focus: true };
	assert.equal(factionWorkStep(worse, fixed, player, { type: "FACTION", factionName: "Sector-12", factionWorkType: "hacking" }, "Sector-12"), "security");
	assert.deepEqual(worse.called("singularity.workForFaction"), [["Sector-12", "security", true]]);

	const other = make();
	assert.equal(factionWorkStep(other, state(), player, { ...current, factionName: "NiteSec" }, "CyberSec"), "hacking");
	assert.equal(other.called("singularity.workForFaction").length, 1, "another faction's work is replaced");
});

// --- workStep: what is started, stopped and left alone ---

const GYM_CLASS = { type: "CLASS", classType: GYM_STATS[0][2], location: "Powerhouse Gym" };
const STUDY_CLASS = { type: "CLASS", classType: "STUDYCOMPUTERSCIENCE", location: "Rothman University" };
const player = (changes = {}) => ({
	city: "Sector-12", money: 1e9, factions: [], jobs: {}, mults: { strength_exp: 1, defense_exp: 1, dexterity_exp: 1, agility_exp: 1 },
	skills: { hacking: 500, strength: 1000, defense: 1000, dexterity: 1000, agility: 1000, charisma: 1 }, ...changes,
});
function workWorld(current) {
	return fakeNs({
		overrides: {
			getResetInfo: () => ({ currentNode: 1, ownedSF: new Map(), ownedAugs: new Map(), lastAugReset: 0 }),
			getScriptRam: () => 1, getHostname: () => "home", scan: () => [], hasRootAccess: () => true,
			getServerMaxRam: () => 128, getServerUsedRam: () => 0, scp: () => true,
			exec: () => 7,
			singularity: {
				getCurrentWork: () => current, stopAction: () => true, commitCrime: () => 4000, getFactionRep: () => 0, getCompanyRep: () => 0,
				travelToCity: () => true, gymWorkout: () => true,
			},
		},
	});
}
const passState = (changes = {}) => ({
	config: JSON.parse(JSON.stringify(DEFAULTS)), focus: true, holdCity: false, studyLevel: 50, noCompany: true, goals: {}, gangDone: true,
	travelDone: true, ...changes,
});

test("the karma grind (a slow gang invite) fills the gap when nothing is running or a class is, but never replaces other work", () => {
	const gang = { applies: true, slow: true, crime: "Homicide", missing: ["karma"], chance: 0.5, rate: 100, gain: "karma" };
	for (const current of [null, STUDY_CLASS, { type: "CRIME", crimeType: "Mug" }]) {
		const ns = workWorld(current);
		const { message } = workStep(ns, passState({ gang }), player(), null);
		assert.match(message, /\[gang-invite\] Homicide/, `current work ${JSON.stringify(current)}`);
		assert.deepEqual(ns.called("singularity.commitCrime"), [["Homicide", true]], `current work ${JSON.stringify(current)}`);
	}
	const faction = workWorld({ type: "FACTION", factionName: "CyberSec", factionWorkType: "hacking" });
	workStep(faction, passState({ gang }), player(), null);
	assert.equal(faction.called("singularity.commitCrime").length, 0, "the player's own faction work is left alone");
});

test("a crime-faction invite's crime is started once and kept while it runs", () => {
	const crimeInvite = { applies: true, crime: "Mug", faction: "Tetrads", gain: "karma", rate: 10, chance: 0.8, missing: ["karma"] };
	const run = (current) => {
		const ns = workWorld(current);
		const { message } = workStep(ns, passState({ crimeInvite }), player(), null);
		assert.match(message, /\[crime-invite\] Mug for Tetrads/);
		return ns.called("singularity.commitCrime");
	};
	assert.deepEqual(run(null), [["Mug", true]]);
	assert.deepEqual(run({ type: "CRIME", crimeType: "Shoplift" }), [["Mug", true]], "another crime is replaced");
	assert.deepEqual(run({ type: "CRIME", crimeType: "Mug" }), [], "the same crime is not restarted every pass");
});

test("the gang's gym and training crime are stopped when the gang stops asking, a class or crime the script did not start is not", () => {
	const stops = (current, changes) => {
		const ns = workWorld(current);
		workStep(ns, passState(changes), player(), null);
		return ns.called("singularity.stopAction").length;
	};
	assert.equal(stops(GYM_CLASS, { gangGym: true }), 1, "the gym class the gang asked for");
	assert.equal(stops(STUDY_CLASS, { gangGym: true }), 0, "a study class is not a gym class");
	assert.equal(stops({ type: "CRIME", crimeType: "Mug" }, { gangGym: true, trainedBy: "crime" }), 1, "the crime that trained the gang's combat levels");
	assert.equal(stops({ type: "CRIME", crimeType: "Mug" }, { gangGym: true, trainedBy: "gym" }), 0, "a crime the gym training did not pick");
	assert.equal(stops(GYM_CLASS, {}), 0, "the gang never asked: the player's own class stays");
	assert.equal(stops({ type: "CRIME", crimeType: "Mug" }, { gangCrime: true }), 1, "the gang's crime");
});

// --- trainStep's line ---

const POWERLESS = (changes = {}) => player({ city: "Chongqing", money: 1000, skills: { hacking: 500, strength: 3, defense: 3, dexterity: 3, agility: 3, charisma: 1 }, ...changes });
const sureChances = () => ({ time: Date.now(), gymMult: 1, chances: Object.fromEntries(COMBAT_CRIMES.map(([name]) => [name, 1])) });

test("the training line names the short stats, or says every combat stat when all four are", () => {
	const lineFor = (skills) => {
		const ns = workWorld(null);
		// held in a city with no gym: a crime trains, and its line names what it trains
		return trainStep(ns, passState({ holdCity: true, trainInfo: sureChances() }), POWERLESS({ skills: { hacking: 500, charisma: 1, ...skills } }), null, 850, "[covenant]");
	};
	assert.match(lineFor({ strength: 3, defense: 3, dexterity: 3, agility: 3 }), /trains every combat stat under 850/);
	assert.match(lineFor({ strength: 3, defense: 900, dexterity: 3, agility: 3 }), /trains strength, dexterity, agility under 850/);
	assert.match(lineFor({ strength: 900, defense: 900, dexterity: 900, agility: 3 }), /trains agility under 850/);
});
