// startup.js runPass: stage choice, what starts where, one-shot timing, restarts, and the cases
// where a script is left out. Runs passes against a fake game world (support/fake-world.mjs) with
// the clock mocked, so "10 seconds later" is exact.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fake-world.mjs";
import { runPass, newStartupState, SCRIPTS, CONFIG, passDelay } from "/startup.js";
import { readFileSync } from "node:fs";
import { DEFAULTS } from "/config.js";

const START = 1_800_000_000_000;
const SINGULARITY = { available: true, level: 3, ramMultiplier: 1 };
const NO_SINGULARITY = { available: false, level: 0, ramMultiplier: 16 };
// Rooted servers to place scripts on when home is full (like n00dles and the purchased servers).
const SERVERS = { "n00dles": { ram: 4 }, "foodnstuff": { ram: 16 }, "pserv-0": { ram: 64 } };

/** A world, plus a pass function that keeps its state between calls. */
function setup(t, { requested = "auto", sf4 = NO_SINGULARITY, restart = false, ...world } = {}) {
	t.mock.timers.enable({ apis: ["Date"], now: START });
	const game = fakeWorld({ servers: SERVERS, ...world });
	const state = newStartupState(sf4, restart);
	return { game, state, pass: () => runPass(game.ns, requested, state), tick: (ms) => t.mock.timers.tick(ms) };
}
const oneShots = SCRIPTS.filter((entry) => entry.oneShot).map((entry) => entry.script);
const runningOneShots = (game) => game.names().filter((name) => oneShots.includes(name));

test("the stage follows home RAM (startupStages), or the one asked for", (t) => {
	const stages = DEFAULTS.startupStages;
	for (const [ram, expected] of [[8, "start"], [stages.early, "early"], [stages.mid, "mid"], [stages.late, "late"], [4096, "late"]]) {
		const { state, pass } = setup(t, { homeRam: ram });
		pass();
		assert.equal(state.stage, expected, `${ram}GB home`);
		t.mock.timers.reset();
	}
	const { state, pass } = setup(t, { homeRam: 8, requested: "mid" });
	pass();
	assert.equal(state.stage, "mid");
});

test("fresh BitNode, 8GB home, no Singularity: the batcher runs off home with its imports, no Singularity script starts", (t) => {
	const { game, pass } = setup(t, { homeRam: 8, scriptRam: (script) => (script === "hack/batcher.js" ? 10 : 2) });
	pass();
	const batcher = game.running().find((proc) => proc.filename === "hack/batcher.js");
	assert.ok(batcher, "batcher started");
	assert.notEqual(batcher.host, "home");
	const copied = game.copied.get(batcher.host);
	for (const file of ["hack/batcher.js", "utils/ram-pool.js", "utils/ram-reserve.js", "utils/notify.js", "utils/bitnode-mults.js", "utils/config.js"]) {
		assert.ok(copied.has(file), `${file} copied along`);
	}
	assert.deepEqual(game.names().filter((name) => name.startsWith("singularity/")), []);
	assert.ok(game.names("home").includes("tools/reminders.js"), "the no-Singularity reminders run on home");
});

test("only one one-shot at a time, and one that is always ready can't starve the rest", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY });
	pass();
	const first = runningOneShots(game);
	assert.equal(first.length, 1, `one one-shot, got ${first.join(", ")}`);
	tick(15_000);
	pass();
	assert.deepEqual(runningOneShots(game), first, "none more while it runs");
	game.exit(first[0]);
	tick(15_000);
	pass();
	const second = runningOneShots(game);
	assert.equal(second.length, 1);
	assert.notEqual(second[0], first[0], "one that never ran goes before the one that just did");
});

test("a one-shot isn't started again before its `every` has passed", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 8, node: 4, sf4: SINGULARITY });
	pass();
	const [first] = runningOneShots(game);
	const entry = SCRIPTS.find((item) => item.script === first);
	game.exit(first);
	// Leave only this one-shot due: every other one-shot is skipped in the config.
	game.ns.write("data/config.json", JSON.stringify({ startupSkip: oneShots.filter((name) => name !== first) }), "w");
	tick(entry.every - 1000);
	pass();
	assert.deepEqual(runningOneShots(game), []);
	tick(2000);
	pass();
	assert.deepEqual(runningOneShots(game), [first]);
});

test("a script whose ready check says no work isn't started (gang manager without a gang)", (t) => {
	const { game, pass } = setup(t, { homeRam: 64 });
	pass();
	assert.ok(!game.names().includes("gang/gang-manager.js"));
});

test("startupSkip in data/config.json leaves a script out", (t) => {
	const { game, pass } = setup(t, { homeRam: 64, files: { "data/config.json": JSON.stringify({ startupSkip: ["hack/batcher.js"] }) } });
	pass();
	assert.ok(!game.names().includes("hack/batcher.js"));
	assert.ok(game.names().includes("hacknet/hacknet-manager.js"));
});

test("a script that stops is restarted after a wait that doubles when it keeps stopping soon", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 64 });
	pass();
	assert.ok(game.names().includes("hacknet/hacknet-manager.js"));
	tick(10_000);
	game.exit("hacknet/hacknet-manager.js");
	pass(); // notices it stopped after 10 s: wait doubles from restartMinMs
	const wait = CONFIG.restartMinMs * 2;
	tick(wait - 1000);
	pass();
	assert.ok(!game.names().includes("hacknet/hacknet-manager.js"), "still waiting");
	tick(2000);
	pass();
	assert.ok(game.names().includes("hacknet/hacknet-manager.js"), "restarted");
});

test("a script that ran a long time and stopped gets the short wait and a toast", (t) => {
	const { game, pass, tick } = setup(t, { homeRam: 64 });
	pass();
	tick(CONFIG.longRunMs + 1000);
	game.exit("hacknet/hacknet-manager.js");
	pass();
	assert.ok(game.ns.toasts.some((line) => /hacknet-manager.js stopped after/.test(line)));
	tick(CONFIG.restartMinMs + 1000);
	pass();
	assert.ok(game.names().includes("hacknet/hacknet-manager.js"));
});

test("a new stage swaps the Go bot's opponent instead of running two bots", (t) => {
	const { game, pass } = setup(t, { homeRam: DEFAULTS.startupStages.early });
	pass();
	const bots = () => game.running().filter((proc) => proc.filename === "go/go-bot.js").map((proc) => proc.args.join(" "));
	assert.deepEqual(bots(), ["--opponent Netburners"]);
	game.hosts.home.ram = DEFAULTS.startupStages.mid;
	pass();
	assert.deepEqual(bots(), ["--opponent The Black Hand"]);
});

test("--restart stops our running scripts once and starts them again", (t) => {
	const { game, pass } = setup(t, { homeRam: 64, restart: true });
	const oldPid = game.start("hacknet/hacknet-manager.js");
	const notOurs = game.start("my-own-script.js");
	pass();
	const manager = game.running().find((proc) => proc.filename === "hacknet/hacknet-manager.js");
	assert.ok(manager && manager.pid !== oldPid, "restarted with a new pid");
	assert.ok(game.running().some((proc) => proc.pid === notOurs), "other scripts are left alone");
	pass();
	assert.equal(game.running().find((proc) => proc.filename === "hacknet/hacknet-manager.js").pid, manager.pid, "only once");
});

test("an old looping copy of a one-shot (other args) is stopped", (t) => {
	const { game, pass } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY });
	const looping = game.start("singularity/player-work.js", "home", []);
	pass();
	assert.ok(!game.running().some((proc) => proc.pid === looping));
});

test("where hacking pays almost nothing, the batcher is stopped and the stock trader starts early", (t) => {
	const mults = { node: 8, mults: { ScriptHackMoney: 0, ScriptHackMoneyGain: 0 }, others: {} };
	const { game, pass } = setup(t, {
		homeRam: 64, node: 8, sourceFiles: [[5, 1]],
		files: { "data/bitnode.txt": "8", "data/bitnode-mults.json": JSON.stringify(mults) },
	});
	game.start("hack/batcher.js", "pserv-0");
	pass();
	assert.ok(!game.names().includes("hack/batcher.js"), "batcher stopped");
	assert.ok(game.names("home").includes("stocks/stock-trader.js"), "stock trader at the early stage");
});

test("without Singularity nothing in singularity/ starts, at any stage", (t) => {
	const { game, pass } = setup(t, { homeRam: 4096 });
	pass();
	assert.deepEqual(game.names().filter((name) => name.startsWith("singularity/")), []);
	assert.ok(!game.names().includes("share/share-manager.js"), "needsSF4 scripts too");
});

test("the first one-shot after a reset is the player's, and the queue behind a running one-shot asks for quick passes", (t) => {
	const { game, pass } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY });
	const result = pass();
	const firstEntry = SCRIPTS.find((entry) => entry.script === runningOneShots(game)[0]);
	assert.ok(firstEntry.first, `${firstEntry.script} is marked first`);
	assert.equal(result.queued, true, "others are due behind it, so the next pass comes after queueMs");
	assert.ok(CONFIG.queueMs < CONFIG.passMs);
	// Once it has exited, the next one starts on the very next (quick) pass and the queue drains.
	let guard = 0;
	let last = result;
	while (last.queued && guard++ < 30) {
		const running = runningOneShots(game);
		for (const name of running) game.exit(name);
		last = pass();
	}
	assert.equal(last.queued, false, "nothing left behind the last one");
});

test("no quick passes when no one-shot is waiting", (t) => {
	const { game, pass } = setup(t, { homeRam: 8, node: 4, sf4: SINGULARITY });
	game.ns.write("data/config.json", JSON.stringify({ startupSkip: oneShots.slice(1) }), "w");
	assert.equal(pass().queued, false);
});

test("regression: the main loop sleeps queueMs while one-shots are queued, passMs otherwise", () => {
	assert.equal(passDelay({ queued: true }), CONFIG.queueMs);
	assert.equal(passDelay({ queued: false }), CONFIG.passMs);
	assert.equal(passDelay(undefined), CONFIG.passMs);
	// The loop must use it: queueMs was once defined, and runPass returned queued, but the loop never slept on it.
	const source = readFileSync(new URL("../startup.js", import.meta.url), "utf8");
	assert.match(source, /await ns\.sleep\(passDelay\(/);
});

test("a big script that may leave home starts on another server first, so home keeps room for the home-only ones", (t) => {
	const heavyGb = 128 * CONFIG.heavyShare + 5;
	const { game, pass } = setup(t, {
		homeRam: 128, servers: { "pserv-0": { ram: 512 } },
		scriptRam: (script) => (script === "go/go-bot.js" ? heavyGb : script === "contracts/solve-contracts.js" ? heavyGb : 2),
	});
	pass();
	const bot = game.running().find((proc) => proc.filename === "go/go-bot.js");
	assert.ok(bot, "the big script started");
	assert.equal(bot.host, "pserv-0", "it went to the other server although home had room");
	const small = game.running().find((proc) => proc.filename === "hack/batcher.js");
	assert.equal(small?.host, "home", "a small script still starts on home");
	const homeOnly = game.running().find((proc) => proc.filename === "contracts/solve-contracts.js");
	assert.equal(homeOnly?.host, "home", "a big home-only script stays on home");
});

test("a big script falls back to home when no other server has room", (t) => {
	const heavyGb = 128 * CONFIG.heavyShare + 5;
	const { game, pass } = setup(t, { homeRam: 128, servers: {}, scriptRam: (script) => (script === "go/go-bot.js" ? heavyGb : 2) });
	pass();
	assert.equal(game.running().find((proc) => proc.filename === "go/go-bot.js")?.host, "home");
});

// --- a script too big for every server says so (Singularity RAM multiplier outside BitNode 4) ---
import { noRoomLine } from "/startup.js";
import { readReservations } from "/utils/ram-reserve.js";

test("a script that fits some server is just 'no room yet'; one bigger than every server says why, with the Source-File 4 multiplier for a Singularity script", () => {
	assert.equal(noRoomLine("a.js", "30GB", 30, "64GB", 64, null), "a.js (30GB)", "it will start when RAM frees up");
	const big = noRoomLine("singularity/player-work.js", "431.5GB", 431.5, "128GB", 128, { ramMultiplier: 16, level: 1 });
	assert.match(big, /bigger than every server \(largest 128GB\)/);
	assert.match(big, /16x RAM at SF4\.1/, "names the multiplier the player can change");
	assert.match(big, /level 3 brings it back to 1x/);
	assert.match(noRoomLine("singularity/player-work.js", "112GB", 112, "64GB", 64, { ramMultiplier: 4, level: 2 }), /4x RAM at SF4\.2/);
	const noMultiplier = noRoomLine("hack/batcher.js", "600GB", 600, "128GB", 128, null);
	assert.doesNotMatch(noMultiplier, /Singularity/, "other scripts get no Singularity note");
	assert.doesNotMatch(noRoomLine("singularity/x.js", "40GB", 40, "32GB", 32, { ramMultiplier: 1, level: 3 }), /Singularity calls/, "at 1x the multiplier is not the reason");
});

test("regression: a one-shot too big for every server doesn't starve the other one-shots (it never started, so it stayed the 'waited longest' and was picked first for ever)", (t) => {
	const impossible = oneShots[1];
	const play = (scriptRam) => {
		const { game, pass, tick } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY, scriptRam });
		const ran = new Set();
		for (let round = 0; round < 40; round++) {
			pass();
			for (const name of runningOneShots(game)) { ran.add(name); game.exit(name); }
			tick(CONFIG.queueMs + 1);
		}
		t.mock.timers.reset();
		return ran;
	};
	const baseline = play(() => 2);
	const ran = play((script) => (script === impossible ? 5000 : 2));
	assert.ok(baseline.has(impossible), "the premise: it runs when it fits");
	assert.ok(!ran.has(impossible), `${impossible} cannot fit anywhere, so it never starts`);
	const lost = [...baseline].filter((name) => name !== impossible && !ran.has(name));
	assert.deepEqual(lost, [], "every other one-shot that runs without the oversized one still runs with it");
});

test("regression: room is kept free for the first script a server could hold, not for one bigger than every single server (that one found no server, and nothing else got a reservation)", (t) => {
	const servers = { "pserv-0": { ram: 64 }, "pserv-1": { ram: 64 }, "pserv-2": { ram: 64 }, "pserv-3": { ram: 64 } };
	const { game, pass } = setup(t, {
		homeRam: 8, requested: "early", money: 1e9, servers,
		// the batcher needs 100GB: more than any one server, within the share of the network scripts may take
		scriptRam: (script) => (script === "hack/batcher.js" ? 100 : script === "pserv/pserv-manager.js" ? 30 : script === "filler.js" ? 40 : 2),
	});
	for (const host of Object.keys(servers)) { game.ns.scp("filler.js", host); game.ns.exec("filler.js", host); } // 24GB left on each: the 30GB script waits too
	pass();
	assert.ok(!game.names().includes("hack/batcher.js"), "the oversized script never starts");
	const held = readReservations(game.ns)["startup.js"];
	assert.ok(held, "a reservation is posted for the script that could fit");
	assert.equal(held.ram, 30);
});

test("regression: a first one-shot with no room right now doesn't block the other one-shots (player-work.js on a 64GB home held the queue for 16 hours)", (t) => {
	// Home is full of daemons and every other server is too small for player-work.js, as on a 64GB BitNode 9 home with 26GB of stock trader.
	const scriptRam = (script) => (script === "singularity/player-work.js" ? 32.5 : script === "stocks/stock-trader.js" ? 26.35 : 2);
	const { game, pass, tick } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY, servers: { "n00dles": { ram: 4 } }, scriptRam });
	game.start("hack/filler-a.js", "home", [], 1); // 2GB each: fill home to leave 8GB
	for (let index = 0; index < 27; index++) game.start(`fill-${index}.js`, "home", [], 1);
	for (let index = 0; index < 8; index++) { pass(); const [shot] = runningOneShots(game); if (shot) game.exit(shot); tick(61_000); }
	const ran = new Set();
	for (let index = 0; index < 12; index++) {
		pass();
		for (const shot of runningOneShots(game)) { ran.add(shot); game.exit(shot); }
		tick(61_000);
	}
	assert.ok(!ran.has("singularity/player-work.js"), "player-work.js really has no room in this setup");
	assert.ok([...ran].some((script) => script !== "singularity/player-work.js"), `other one-shots still run (ran: ${[...ran].join(", ")})`);
});

test("a first one-shot with no room for a quarter hour says so in a toast, once", (t) => {
	const scriptRam = (script) => (script === "singularity/player-work.js" ? 32.5 : 2);
	const { game, pass, tick } = setup(t, { homeRam: 64, node: 4, sf4: SINGULARITY, servers: {}, scriptRam });
	for (let index = 0; index < 27; index++) game.start(`fill-${index}.js`, "home", [], 1);
	for (let minute = 0; minute < 20; minute++) { pass(); for (const shot of runningOneShots(game)) game.exit(shot); tick(60_000); }
	const toasts = game.ns.toasts.filter((line) => /player-work\.js .*found no room/.test(line));
	assert.equal(toasts.length, 1, "told once per episode, not every pass");
});
