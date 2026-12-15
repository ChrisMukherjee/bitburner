// startup.js decisions that the main startup tests left unchecked (found with `npm run mutate -- startup.js`): how much
// RAM off home counts as used, a daemon's run time, which scripts may leave home, room kept free, the Singularity notes,
// the one-time status print, stage-change toasts and mechanicGates. Same fake world as startup.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fake-world.mjs";
import { runPass, newStartupState, SCRIPTS, CONFIG } from "/startup.js";

const START = 1_800_000_000_000;
const SINGULARITY = { available: true, level: 3, ramMultiplier: 1 };
const NO_SINGULARITY = { available: false, level: 0, ramMultiplier: 16 };
const SERVERS = { "n00dles": { ram: 4 }, "foodnstuff": { ram: 16 }, "pserv-0": { ram: 64 } };
const oneShots = SCRIPTS.filter((entry) => entry.oneShot).map((entry) => entry.script);

function setup(t, { requested = "auto", sf4 = NO_SINGULARITY, restart = false, ...world } = {}) {
	t.mock.timers.enable({ apis: ["Date"], now: START });
	const game = fakeWorld({ servers: SERVERS, ...world });
	const state = newStartupState(sf4, restart);
	return { game, state, pass: () => runPass(game.ns, requested, state), tick: (ms) => t.mock.timers.tick(ms) };
}

test("RAM that our scripts use off home counts against the share they may take: a big script stays home once the other servers are full of ours", (t) => {
	const heavyGb = 128 * CONFIG.heavyShare + 5;
	const scriptRam = (script) => (script === "go/go-bot.js" ? heavyGb : script === "hack/batcher.js" ? 400 : 2);
	const { game, pass } = setup(t, { homeRam: 128, servers: { "pserv-0": { ram: 512 } }, scriptRam });
	// The batcher already holds 400GB of the 512GB: more than the share of the network scripts may take, though 112GB is free.
	game.start("hack/batcher.js", "pserv-0");
	pass();
	assert.equal(game.running().find((proc) => proc.filename === "go/go-bot.js")?.host, "home", "it must not go off home: that share is used up");
});

test("a daemon that keeps running isn't treated as new on every pass: its run time counts from when it started", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 64 });
	pass();
	for (let elapsed = 0; elapsed <= CONFIG.longRunMs + CONFIG.passMs; elapsed += CONFIG.passMs) {
		tick(CONFIG.passMs);
		pass();
	}
	game.exit("hacknet/hacknet-manager.js");
	pass();
	assert.ok(game.ns.toasts.some((line) => /hacknet-manager.js stopped after/.test(line)), "ran longer than longRunMs: the long-run toast");
});

test("a one-shot that is running is not tracked as a daemon, so its exit isn't announced as a stop", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 8, node: 4, sf4: SINGULARITY });
	pass();
	const [shot] = game.names().filter((name) => oneShots.includes(name));
	assert.ok(shot, "a one-shot started");
	tick(CONFIG.passMs);
	pass(); // sees it running
	game.exit(shot);
	tick(CONFIG.passMs);
	pass();
	assert.ok(!game.ns.logs.some((line) => line.includes(`${shot} stopped`)), "no 'stopped; next try' line for a one-shot");
	assert.ok(!game.ns.toasts.some((line) => line.includes(`${shot} stopped`)));
});

test("a home-only script that doesn't fit on home waits; it is never placed on another server", (t) => {
	const { game, pass } = setup(t, {
		homeRam: 64, requested: "late", servers: { "pserv-0": { ram: 512 } },
		scriptRam: (script) => (script === "contracts/solve-contracts.js" ? 70 : 2),
	});
	pass();
	assert.ok(SCRIPTS.find((entry) => entry.script === "contracts/solve-contracts.js")?.homeOnly, "the premise: it is home-only");
	assert.ok(!game.names().includes("contracts/solve-contracts.js"), "not started anywhere");
	assert.ok(game.ns.terminal.some((line) => line.includes("contracts/solve-contracts.js") && line.includes("no room")), "reported as no room");
});

test("the pass log and the start summary say where a script went: nothing extra on home, [on <server>] off home", (t) => {
	const { game, pass } = setup(t, { homeRam: 8, scriptRam: (script) => (script === "hack/batcher.js" ? 10 : 2) });
	pass();
	const started = game.ns.terminal.find((line) => line.startsWith("  started:"));
	assert.match(started, /hack\/batcher\.js \[on [\w-]+\]/, "the batcher went off home");
	assert.doesNotMatch(started, /\[on home\]/, "scripts on home carry no tag");
});

test("a one-shot's log line names the server only when it went off home", (t) => {
	const placed = (scriptRam, homeRam) => {
		const { game, pass } = setup(t, { homeRam, node: 4, sf4: SINGULARITY, scriptRam });
		pass();
		t.mock.timers.reset();
		return game.ns.logs.filter((line) => line.startsWith("[startup] one-shot"));
	};
	const onHome = placed(() => 2, 64);
	assert.equal(onHome.length, 1);
	assert.doesNotMatch(onHome[0], /\[on /, "on home: no tag");
	const off = placed(() => 10, 8);
	assert.equal(off.length, 1);
	assert.match(off[0], /\[on [\w-]+\]$/, "off home: the server is named");
});

// A world where the 30GB script waits and room is reserved for it (as in startup.test.mjs).
function reservedWorld(t) {
	const servers = { "pserv-0": { ram: 64 }, "pserv-1": { ram: 64 }, "pserv-2": { ram: 64 }, "pserv-3": { ram: 64 } };
	const world = setup(t, {
		homeRam: 8, requested: "early", money: 1e9, servers,
		scriptRam: (script) => (script === "hack/batcher.js" ? 100 : script === "pserv/pserv-manager.js" ? 30 : script === "filler.js" ? 40 : 2),
	});
	for (const host of Object.keys(servers)) { world.game.ns.scp("filler.js", host); world.game.ns.exec("filler.js", host); }
	return world;
}

test("room kept free for a waiting script is announced once, not on every pass", (t) => {
	const { game, pass, tick } = reservedWorld(t);
	pass();
	const keeping = () => game.ns.logs.filter((line) => line.includes("keeping 30GB free"));
	assert.equal(keeping().length, 1, "announced the first time");
	for (let index = 0; index < 3; index++) { tick(CONFIG.passMs); pass(); }
	assert.equal(keeping().length, 1, "the same script still waiting: not announced again");
});

test("the 'why nothing started' file is written when it changes, not on every pass", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 64 });
	const writes = () => game.ns.called("write").filter(([file]) => file === "data/startup-why.txt").length;
	pass();
	assert.equal(writes(), 1, "written on the first pass");
	assert.match(game.ns.files["data/startup-why.txt"], /nothing is waiting/);
	tick(CONFIG.passMs);
	pass();
	assert.equal(writes(), 1, "unchanged: not rewritten");
});

test("the first-pass summary: skipped Singularity scripts without the API; a RAM-multiplier note only when it can matter", (t) => {
	const run = (sf4, extra) => {
		const { game, pass } = setup(t, { sf4, ...extra });
		pass();
		t.mock.timers.reset();
		return game.ns.terminal;
	};
	const skipped = (lines) => lines.some((line) => /skipped \d+ Singularity scripts/.test(line));
	const note = (lines) => lines.some((line) => /Singularity calls cost/.test(line));
	const small = { homeRam: 8, scriptRam: () => 20 }; // nothing fits anywhere: everything is "no room"
	assert.ok(skipped(run(NO_SINGULARITY, { homeRam: 64 })), "no Singularity: told what was skipped");
	assert.ok(!skipped(run(SINGULARITY, { homeRam: 64 })), "with Singularity nothing is skipped, so no 'skipped 0' line");
	const crowded = run({ available: true, level: 1, ramMultiplier: 16 }, small);
	assert.ok(note(crowded), "16x RAM and scripts waiting for room: the note");
	assert.ok(!note(run({ available: true, level: 1, ramMultiplier: 16 }, { homeRam: 4096 })), "16x but everything fits: no note");
	assert.ok(!note(run(SINGULARITY, small)), "1x: the multiplier isn't the reason, no note");
});

test("by hand (no parent script) startup ends with the status screen; started by another script it doesn't", (t) => {
	const roomy = { homeRam: 256 };
	const byHand = setup(t, { ...roomy, overrides: { getRunningScript: () => ({ parent: 0 }) } });
	byHand.pass();
	assert.ok(byHand.game.names().includes("tools/status.js"), "status started");
	assert.ok(!byHand.game.ns.terminal.some((line) => line.includes("no room on home for")), "and no 'no room' note when it started");
	t.mock.timers.reset();
	const auto = setup(t, roomy);
	auto.pass();
	assert.ok(!auto.game.names().includes("tools/status.js"), "started by a script (after a reset): no status print");
	t.mock.timers.reset();
	const full = setup(t, { ...roomy, scriptRam: (script) => (script === "tools/status.js" ? 100_000 : 2), overrides: { getRunningScript: () => ({ parent: 0 }) } });
	full.pass();
	assert.ok(full.game.ns.terminal.some((line) => line.includes("no room on home for")), "no room for it: says to type status later");
});

test("a changed stage is announced once, a stage that stays the same is not", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 8 });
	const stageToasts = () => game.ns.toasts.filter((line) => /stage "/.test(line));
	pass(); // the first pass prints the full summary instead
	tick(CONFIG.passMs);
	pass();
	assert.equal(stageToasts().length, 0, "same stage as before: nothing");
	game.hosts.home.ram = 1024;
	tick(CONFIG.passMs);
	pass();
	assert.equal(stageToasts().length, 1, "home grew into the next stage");
	assert.match(stageToasts()[0], /stage "late"/);
	tick(CONFIG.passMs);
	pass();
	assert.equal(stageToasts().length, 1, "and not again on the next pass");
});

// --- mechanicGates: a script that lives on a multiplier is left out where it is tiny ---
function gated(t, { multipliers, config = {}, script = "hacknet/hacknet-manager.js", withFile = true }) {
	const files = { "data/config.json": JSON.stringify({ mechanicGates: config }) };
	if (withFile) {
		files["data/bitnode.txt"] = "1";
		files["data/bitnode-mults.json"] = JSON.stringify({ node: 1, mults: multipliers, others: {} });
	}
	const { game, pass } = setup(t, { homeRam: 64, node: 1, files });
	pass();
	t.mock.timers.reset();
	return { running: game.names().includes(script), said: game.ns.terminal.filter((line) => line.includes(`${script} left out`)) };
}

test("mechanicGates: a script whose multiplier is below the minimum is left out and the terminal says so once", (t) => {
	const low = gated(t, { multipliers: { HacknetNodeMoney: 0.05 } });
	assert.equal(low.running, false);
	assert.equal(low.said.length, 1);
	assert.match(low.said[0], /hacknet\/hacknet-manager\.js left out: HacknetNodeMoney is 0\.05/);
	const fine = gated(t, { multipliers: { HacknetNodeMoney: 1 } });
	assert.equal(fine.running, true, "a multiplier at or above the minimum doesn't gate it");
	assert.deepEqual(fine.said, []);
});

test("mechanicGates: enabled false, `force`, and unknown multipliers all start the script anyway", (t) => {
	const tiny = { HacknetNodeMoney: 0.05 };
	assert.equal(gated(t, { multipliers: tiny, config: { enabled: false } }).running, true, "kill switch");
	assert.equal(gated(t, { multipliers: tiny, config: { force: ["hacknet/hacknet-manager.js"] } }).running, true, "forced");
	assert.equal(gated(t, { multipliers: tiny, config: { force: ["gang/gang-manager.js"] } }).running, false, "forcing another script changes nothing");
	// Without saved multipliers every value reads as 1; a minimum above 1 must still not gate anything.
	assert.equal(gated(t, { multipliers: {}, config: { minMultiplier: 5 }, withFile: false }).running, true, "unknown multipliers gate nothing");
});
