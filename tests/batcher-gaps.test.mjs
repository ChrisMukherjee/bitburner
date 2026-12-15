// hack/batcher.js decisions that tests/batcher*.test.mjs left unchecked, found with `npm run mutate -- hack/batcher.js`:
// when targets are re-ranked and what the log says, which targets are skipped or capped, which plan the hysteresis
// picks, the stats-port handshake, the money window in stepTarget and the size of an unprepped target's grow wave.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { hackingSim } from "./support/fake-hacking.mjs";
import { main, CONFIG, makePlan, pickPlan, placeOp, batchRamMs, stepTarget, newTargetState, measureTargets, prepWave } from "/hack/batcher.js";

const MIN = 60_000;
const SCRIPT_RAM = { hack: 1.7, grow: 1.75, weaken: 1.75 };
const TIMES = { hack: 1000, grow: 3200, weaken: 4000 };
const TARGET = "phantasy";
const JOESGUNS = { maxMoney: 2.5e6, minSecurity: 5, requiredLevel: 10, growth: 20 };

/** Records every print with the simulated time it was made at. */
function timedPrints(sim) {
	const prints = [];
	const print = sim.ns.print;
	sim.ns.print = (line) => { prints.push({ time: Date.now() - sim.start, line: String(line) }); return print(line); };
	return prints;
}

test("targets are re-ranked once per retargetMs, and a change is logged with what was added and what drains", async () => {
	const sim = hackingSim({ homeRam: 64, hacking: 300, servers: {
		joesguns: JOESGUNS,
		phantasy: { maxMoney: 2.4e8, minSecurity: 7, requiredLevel: 400, growth: 25 },
		pserv: { ram: 128 },
	} });
	const prints = timedPrints(sim);
	sim.at(1000, (world) => { world.hacking = 500; }); // phantasy becomes hackable just after the first ranking
	await sim.run(main, 3 * MIN);
	const lines = prints.filter((entry) => entry.line.startsWith("[batcher] Targets:"));
	assert.equal(lines.length, 2, "one line when the first targets are chosen, one when they change; none while nothing changes");
	assert.equal(lines[0].line, "[batcher] Targets: joesguns | added joesguns", "nothing was draining at the start");
	assert.equal(lines[1].line, "[batcher] Targets: phantasy | added phantasy | draining joesguns");
	assert.ok(lines[0].time < CONFIG.retargetMs / 4);
	// Not before the interval is up, and not long after it
	assert.ok(lines[1].time - lines[0].time >= CONFIG.retargetMs - 1000, `re-ranked after only ${lines[1].time - lines[0].time}ms`);
	assert.ok(lines[1].time - lines[0].time <= CONFIG.retargetMs + 2000, `re-ranked ${lines[1].time - lines[0].time}ms after the first pass`);
});

test("a target dropping out of the set is logged as draining only (nothing added)", async () => {
	const sim = hackingSim({ homeRam: 64, hacking: 500, servers: {
		joesguns: JOESGUNS,
		phantasy: { maxMoney: 2.4e8, minSecurity: 7, requiredLevel: 400, growth: 25 },
		pserv: { ram: 128 },
	} });
	const prints = timedPrints(sim);
	sim.at(2000, (world) => { world.hacking = 100; }); // phantasy is out of reach after the first ranking
	await sim.run(main, 3 * MIN);
	const lines = prints.filter((entry) => entry.line.startsWith("[batcher] Targets:")).map((entry) => entry.line);
	assert.equal(lines[0], "[batcher] Targets: phantasy | added phantasy");
	assert.equal(lines.at(-1), "[batcher] Targets: joesguns | added joesguns | draining phantasy");
});

/** Runs the no-Formulas batcher for a while with target-stats.js answers changed by `edit(targets)`. */
async function runWithStats(servers, edit, ms = MIN, ram = 262144) {
	const sim = hackingSim({ formulas: false, homeRam: 64, servers: { ...servers, pserv: { ram } } });
	const exec = sim.ns.exec;
	sim.ns.exec = (script, host, ...rest) => {
		const pid = exec(script, host, ...rest);
		if (pid && String(script).endsWith("target-stats.js")) edit(sim.port(27).targets);
		return pid;
	};
	const prints = timedPrints(sim);
	await sim.run(main, ms);
	const targets = prints.filter((entry) => entry.line.startsWith("[batcher] Targets:")).map((entry) => entry.line);
	return { sim, targets };
}
const TWO = { joesguns: JOESGUNS, "hong-fang-tea": { ...JOESGUNS, maxMoney: 2e6, requiredLevel: 30 } };

test("without Formulas.exe a server whose measured hack chance is 0 is never a target, even with RAM to spare", async () => {
	const { sim, targets } = await runWithStats(TWO, (stats) => { stats["hong-fang-tea"].chance = 0; });
	assert.ok(targets.length > 0 && targets.every((line) => !line.includes("hong-fang-tea")), targets.join("\n"));
	assert.ok(sim.hacks.length > 0 && sim.hacks.every((hack) => hack.target === "joesguns"));
});

test("without Formulas.exe a server whose measured hack percent is 0 is never a target", async () => {
	const { sim, targets } = await runWithStats(TWO, (stats) => { stats["hong-fang-tea"].hackPerThread = 0; });
	assert.ok(targets.every((line) => !line.includes("hong-fang-tea")), targets.join("\n"));
	assert.ok(sim.hacks.length > 0 && sim.hacks.every((hack) => hack.target === "joesguns"));
});

test("without Formulas.exe a server target-stats.js did not measure is skipped, the rest still run", async () => {
	const { sim, targets } = await runWithStats(TWO, (stats) => { delete stats["hong-fang-tea"]; });
	assert.ok(targets.every((line) => !line.includes("hong-fang-tea")), targets.join("\n"));
	assert.ok(sim.hacks.length > 0 && sim.hacks.every((hack) => hack.target === "joesguns"));
});

test("maxTargets caps how many targets are batched at once, however much RAM is left", async () => {
	const saved = CONFIG.maxTargets;
	CONFIG.maxTargets = 1;
	try {
		const { sim, targets } = await runWithStats(TWO, () => {});
		assert.equal(targets.length, 1, targets.join("\n"));
		assert.equal(targets[0].replace("[batcher] Targets: ", "").split(" | ")[0].split(", ").length, 1, "one target in the list");
		assert.equal(new Set(sim.hacks.map((hack) => hack.target)).size, 1);
	} finally {
		CONFIG.maxTargets = saved;
	}
	// Control: with the normal cap the same network batches both
	const { targets } = await runWithStats(TWO, () => {});
	assert.ok(targets[0].includes("joesguns") && targets[0].includes("hong-fang-tea"), targets[0]);
});

function planNs() {
	return fakeNs({
		overrides: {
			getServerMinSecurityLevel: () => 5,
			getServerSecurityLevel: () => 5,
			getServerRequiredHackingLevel: () => 100,
			getServerMaxMoney: () => 1e9,
			getServerMoneyAvailable: () => 1e9,
			getHackTime: () => TIMES.hack,
			getGrowTime: () => TIMES.grow,
			getWeakenTime: () => TIMES.weaken,
		},
	});
}
const planCtx = () => ({
	fx: null, weakenPerThread: 0.05, homeBonus: 1,
	stats: { targets: { [TARGET]: { security: 5, hackPerThread: 0.002, chance: 1, growPerLn: 400 } } },
});

test("pickPlan's money rate is within the 2% hysteresis of the best any batch size would give", () => {
	const ns = planNs();
	const spacing = CONFIG.gapMs * 4;
	for (const budget of [20, 40, 80, 150, 300, 600, 1500, 5000, 20000, 100000]) {
		const picked = pickPlan(ns, TARGET, 0.002, TIMES, budget, SCRIPT_RAM, planCtx());
		if (!picked) continue;
		let bestRate = 0;
		const fractions = [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15];
		for (let fraction = CONFIG.hackFraction; fraction >= 0.0005; fraction /= 2) fractions.push(fraction);
		for (const fraction of fractions) {
			if (fraction > CONFIG.maxHackFraction) continue;
			const plan = makePlan(ns, TARGET, 0.002, fraction, SCRIPT_RAM, planCtx());
			if (plan.ramCost > budget * CONFIG.maxBatchShare) continue;
			bestRate = Math.max(bestRate, plan.stolen / Math.max(spacing, batchRamMs(plan, TIMES, SCRIPT_RAM) / budget));
		}
		const rate = picked.plan.stolen / Math.max(spacing, picked.ramMs / budget);
		assert.ok(rate * 1.02 >= bestRate * 0.999, `${budget}GB: picked rate ${rate} of a best ${bestRate}`);
		assert.ok(Math.abs(rate - picked.moneyRate) < 1e-9 * Math.max(1, rate), "moneyRate is stolen per max(spacing, ramMs / budget)");
	}
});

test("pickPlan moves to a smaller batch only when it earns clearly more, otherwise keeps the bigger one", () => {
	const ns = planNs();
	const spacing = CONFIG.gapMs * 4;
	const rateOf = (fraction, budget) => {
		const plan = makePlan(ns, TARGET, 0.002, fraction, SCRIPT_RAM, planCtx());
		return plan.stolen / Math.max(spacing, batchRamMs(plan, TIMES, SCRIPT_RAM) / budget);
	};
	// Tight RAM: the rate falls as the batch grows past what the RAM can pace, so a smaller batch wins outright
	const tight = pickPlan(ns, TARGET, 0.002, TIMES, 60, SCRIPT_RAM, planCtx());
	assert.ok(tight.fraction < CONFIG.maxHackFraction, `tight RAM still picked ${tight.fraction}`);
	// Plenty of RAM: the biggest allowed batch earns most
	const roomy = pickPlan(ns, TARGET, 0.002, TIMES, 1e6, SCRIPT_RAM, planCtx());
	assert.equal(roomy.fraction, CONFIG.maxHackFraction);
	assert.ok(rateOf(roomy.fraction, 1e6) >= rateOf(0.4, 1e6));
});

test("measureTargets: only a reply posted after the request counts; a missing or stale one is null after the wait", async () => {
	const realNow = Date.now;
	let clock = 1_800_000_000_000;
	Date.now = () => clock;
	try {
		const run = async (peek) => {
			const ns = fakeNs({ overrides: {
				exec: () => 7,
				peek,
				sleep: async (ms) => { clock += ms; },
			} });
			return measureTargets(ns, ["joesguns"], [{ host: "pserv", freeRam: 100 }], 5.7);
		};
		assert.equal(await run(() => "NULL PORT DATA"), null, "empty port reads as the text NULL PORT DATA, not a reply");
		assert.equal(await run(() => ({ time: clock - 10_000, targets: {} })), null, "an old reply is not the answer to this request");
		const fresh = await run(() => ({ time: clock + 50, targets: { joesguns: {} } }));
		assert.ok(fresh && fresh.targets.joesguns, "a reply posted after the request is returned");
		// Waits up to 3s for the reply, polling
		const before = clock;
		await run(() => "NULL PORT DATA");
		assert.ok(clock - before >= 3000 && clock - before <= 3100, `waited ${clock - before}ms`);
		// A failed exec returns at once
		const failed = fakeNs({ overrides: { exec: () => 0, peek: () => "NULL PORT DATA", sleep: async () => { throw new Error("should not wait"); } } });
		assert.equal(await measureTargets(failed, [], [{ host: "pserv", freeRam: 100 }], 5.7), null);
	} finally {
		Date.now = realNow;
	}
});

test("stepTarget forgets money samples older than the window (2 batch spacings, at least 1s) and keeps the recent ones", () => {
	const ns = planNs();
	const state = newTargetState();
	state.mode = "batch";
	state.spacing = 2000;
	const now = Date.now();
	state.moneySeen = [
		{ time: now - 10_000, money: 1e9 },  // older than 2 x 2000ms
		{ time: now - 5_000, money: 1e9 },   // older than the window too
		{ time: now - 1_000, money: 5e8 },   // inside it
	];
	stepTarget(ns, TARGET, state, 1, [], SCRIPT_RAM, 2000, 0, planCtx());
	const times = state.moneySeen.map((sample) => sample.time);
	assert.equal(state.moneySeen.length, 2, `kept ${times.map((time) => time - now)}`);
	assert.equal(times[0], now - 1_000);
	assert.ok(times[1] >= now, "this tick's sample is added");

	// With a short spacing the window is still at least a second
	const quick = newTargetState();
	quick.mode = "batch";
	quick.spacing = 100;
	quick.moneySeen = [{ time: Date.now() - 800, money: 1e9 }, { time: Date.now() - 1_500, money: 1e9 }];
	stepTarget(ns, TARGET, quick, 1, [], SCRIPT_RAM, 2000, 0, planCtx());
	assert.equal(quick.moneySeen.length, 2, "the 800ms-old sample stays (1s minimum window), the 1.5s-old one goes");
});

test("an old high-money sample no longer hides a target that has really dropped (catch-up growth plans for it)", () => {
	// Money now 50% of max. If a sample from long ago still said "max", the target would look at max money.
	const ns = fakeNs({ overrides: {
		getServerMinSecurityLevel: () => 5, getServerSecurityLevel: () => 5, getServerRequiredHackingLevel: () => 100,
		getServerMaxMoney: () => 1e9, getServerMoneyAvailable: () => 5.5e8,
		getHackTime: () => TIMES.hack, getGrowTime: () => TIMES.grow, getWeakenTime: () => TIMES.weaken,
	} });
	const grown = (seenAgo) => {
		const state = newTargetState();
		state.mode = "batch";
		state.spacing = 200;
		state.moneySeen = [{ time: Date.now() - seenAgo, money: 1e9 }];
		stepTarget(ns, TARGET, state, 1, [], SCRIPT_RAM, 5000, 0, planCtx());
		return state.pending.filter((op) => op.type === "grow").reduce((sum, op) => sum + op.threads, 0);
	};
	assert.ok(grown(60_000) > grown(100), "a stale max-money sample must not stop the catch-up growth");
});

test("prepWave without Formulas sizes the grow wave from the measured grow rate, not 'as much as fits'", () => {
	const launched = [];
	const ns = fakeNs({ overrides: {
		getWeakenTime: () => TIMES.weaken,
		getServerSecurityLevel: () => 5, getServerMinSecurityLevel: () => 5, getServerRequiredHackingLevel: () => 100,
		exec: (script, host, options, ...args) => { launched.push({ script, host, threads: options.threads, args }); return launched.length; },
	} });
	const ctx = { ...planCtx(), scriptRam: SCRIPT_RAM, flight: { time: 0, counts: new Map(), workerRam: 0, launchedSince: new Map() } };
	prepWave(ns, TARGET, [{ host: "pserv", freeRam: 100_000 }], SCRIPT_RAM, 5, 5, 1e9, 5e8, ctx);
	const grow = launched.find((op) => op.script.endsWith("grow.js"));
	const weaken = launched.find((op) => op.script.endsWith("weaken.js"));
	const expected = Math.ceil(400 * Math.log(2) * CONFIG.growSafety);
	assert.equal(grow.threads, expected, "grow threads for doubling the money");
	assert.equal(weaken.threads, Math.ceil(expected * CONFIG.growSecurityPerThread / 0.05) + 1, "weaken covers the grow's security");
});

test("workers are copied once to each rooted server, never to home or to a server without root", async () => {
	const sim = hackingSim({ homeRam: 64, servers: { joesguns: { ...JOESGUNS, ram: 16 }, pserv: { ram: 128 }, locked: { ram: 64, root: false } } });
	sim.ns.nuke = () => false; // the ports can't be opened: `locked` stays without root
	await sim.run(main, MIN);
	const hosts = sim.ns.called("scp").map((args) => args[1]).sort();
	assert.deepEqual(hosts, ["joesguns", "pserv"], "each rooted server once over many ticks, no home, no locked");
});

test("stepTarget tracks the worst money and security of a target only while it is batching", () => {
	const dipped = fakeNs({ overrides: {
		getServerMinSecurityLevel: () => 5, getServerSecurityLevel: () => 8, getServerRequiredHackingLevel: () => 100,
		getServerMaxMoney: () => 1e9, getServerMoneyAvailable: () => 6e8,
		getHackTime: () => TIMES.hack, getGrowTime: () => TIMES.grow, getWeakenTime: () => TIMES.weaken,
	} });
	const batching = newTargetState();
	batching.mode = "batch";
	stepTarget(dipped, TARGET, batching, 1, [], SCRIPT_RAM, 2000, 0, planCtx());
	assert.equal(batching.minMoneyPercent, 60, "batching: lowest money share seen");
	assert.equal(batching.maxSecurityAboveMin, 3, "batching: worst security above min seen");
	const prepping = newTargetState();
	const before = { money: prepping.minMoneyPercent, security: prepping.maxSecurityAboveMin };
	stepTarget(dipped, TARGET, prepping, 1, [], SCRIPT_RAM, 2000, 0, planCtx());
	assert.deepEqual({ money: prepping.minMoneyPercent, security: prepping.maxSecurityAboveMin }, before, "prep waves are not batch dips");
});

test("placeOp: a grow goes whole on home only when home has the RAM; with no home in the pool, or too little, it is spread over the pool", () => {
	const grow = { type: "grow", threads: 100 };
	const noHome = [{ host: "pserv", freeRam: 1000 }];
	assert.deepEqual(placeOp(noHome, grow, SCRIPT_RAM, 2).map((part) => part.host), ["pserv"]);
	const tinyHome = [{ host: "pserv", freeRam: 1000 }, { host: "home", freeRam: 10 }]; // home last, as buildRamPool orders it
	const placed = placeOp(tinyHome, grow, SCRIPT_RAM, 2);
	assert.ok(placed && placed.every((part) => part.host === "pserv"), "home is too small for 50 threads");
	assert.equal(tinyHome[1].freeRam, 10, "home's RAM is untouched");
	const roomyHome = [{ host: "pserv", freeRam: 1000 }, { host: "home", freeRam: 1000 }];
	assert.deepEqual(placeOp(roomyHome, grow, SCRIPT_RAM, 2).map((part) => [part.host, part.threads]), [["home", 50]]);
});
