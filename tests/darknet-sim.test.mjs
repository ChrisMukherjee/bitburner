// darknet/dnet-manager.js and darknet/crawler.js `main`, run in a small darknet (tests/support/fake-dnet.mjs): how the manager
// opens darkweb and seeds the first crawler, what it makes of the crawlers' reports (map, passwords, unsolved servers, the
// summary line), and how a crawler spreads: which neighbours it opens and how, what it reports, when it retries, and what it
// does while earning. The per-pass decisions (stasis, migration, storm) have their own tests in darknet-*.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { darknetWorld, SCRIPT_RAM } from "./support/fake-dnet.mjs";
import { main as manager } from "/darknet/dnet-manager.js";
import { main as crawler } from "/darknet/crawler.js";
import { CRAWLER_SCRIPT, PHISH_SCRIPT, MIGRATE_SCRIPT, CRAWLER_FILES, PASSWORD_FILE, MAP_FILE, HOME_PASSWORD_FILE, MODEL_SUMMARY_FILE, STASIS_TARGET_FILE } from "/darknet/config.js";

const MIN = 60_000;
/** A server whose hint says it uses a factory default, so the hint interpreter's first default opens it. */
const DEFAULT_HINT = { password: "admin", hint: "It still uses the factory default", format: "alphanumeric" };
/** A server whose hint gives nothing the interpreter can use. */
const LOCKED = { password: "93817", hint: "Nobody will ever guess it", format: "numeric" };
const execs = (world, script = CRAWLER_SCRIPT) => world.events.filter((event) => event.kind === "exec" && event.script === script);
const auths = (world, host) => world.events.filter((event) => event.kind === "auth" && event.host === host);
/** The crawler's files on home, as the manager copies them from there. */
const homeFiles = Object.fromEntries(CRAWLER_FILES.map((file) => [file, "// code"]));

// ---- the manager -----------------------------------------------------------------------------------------------------------

test("without DarkscapeNavigator.exe the manager says so on the terminal and touches nothing", async () => {
	const world = darknetWorld({ navigator: false, servers: { darkweb: DEFAULT_HINT } });
	await world.run(manager, "home", ["--once"]);
	assert.match(world.terminal.join("\n"), /DarkscapeNavigator\.exe not found on home/);
	assert.equal(world.events.length, 0, "no login, copy or start");
});

test("--once: darkweb is opened from its hint, its password saved, and a recon crawler started on it; then a summary and stop", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64, blocked: 3 } } });
	await world.run(manager, "home", ["--once"]);
	assert.equal(JSON.parse(world.files.home[PASSWORD_FILE]).darkweb, "admin");
	assert.deepEqual(execs(world).map((event) => [event.host, event.args]), [["darkweb", [0, 0, 0]]], "recon: no earning, stasis or migration");
	assert.ok(CRAWLER_FILES.every((file) => file in world.files.darkweb), "the crawler's files go with it");
	assert.equal(world.servers.darkweb.blocked, 3, "recon frees no RAM: that is for earning");
	assert.match(world.terminal.join("\n"), /recon pass done, 0 servers mapped/);
});

test("a known darkweb password is used as it is, and earning frees darkweb's blocked RAM and starts the crawler with every job on", async () => {
	const world = darknetWorld({ homeFiles: { ...homeFiles, [HOME_PASSWORD_FILE]: JSON.stringify({ darkweb: "s3cret" }) }, servers: { darkweb: { password: "s3cret", hint: "", maxRam: 64, blocked: 3 } } });
	await world.run(manager, "home", [], { sleeps: 1 });
	assert.deepEqual(auths(world, "darkweb").map((event) => event.guess), ["s3cret"], "no guessing when the password is known");
	assert.equal(world.servers.darkweb.blocked, 2, "one reallocation before the crawler starts");
	assert.deepEqual(execs(world)[0].args, [1, 1, 1]);
	const noStasis = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 } } });
	await noStasis.run(manager, "home", ["--no-stasis", "--no-migrate"], { sleeps: 1 });
	assert.deepEqual(execs(noStasis)[0].args, [1, 0, 0]);
	const recon = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 } } });
	await recon.run(manager, "home", ["--recon"], { sleeps: 1 });
	assert.deepEqual(execs(recon)[0].args, [0, 0, 0], "--recon keeps mapping without earning");
});

test("darkweb whose hint opens nothing: a warning on the terminal saying where to put the password, and no crawler", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: LOCKED } });
	await world.run(manager, "home", ["--once"]);
	assert.match(world.terminal.join("\n"), new RegExp(`couldn't open darkweb from its hint\\. Add its password to ${HOME_PASSWORD_FILE.replace(/[./]/g, "\\$&")}`));
	assert.equal(execs(world).length, 0);
});

test("a crawler that doesn't fit on darkweb is reported with the RAM it needs and what is free", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 8 } } });
	await world.run(manager, "home", ["--once"]);
	assert.match(world.printed.join("\n"), new RegExp(`couldn't start the crawler on darkweb: it needs ${SCRIPT_RAM[CRAWLER_SCRIPT]} GB, darkweb has 8\\.0 GB free`));
});

test("a restarted manager reloads the map and stops every crawler, phishing and migrate worker it knows of, so new code spreads", async () => {
	const map = { alpha: { modelId: "ZeroLogon", maxRam: 32 }, gone: { modelId: "ZeroLogon", maxRam: 8 } };
	const world = darknetWorld({
		homeFiles: { ...homeFiles, [MAP_FILE]: JSON.stringify(map) },
		servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 }, alpha: { password: "1", maxRam: 32 }, beta: { password: "2", maxRam: 32 } },
	});
	for (const script of [CRAWLER_SCRIPT, PHISH_SCRIPT, MIGRATE_SCRIPT, "darknet/stasis.js"]) world.start(script, "alpha");
	world.start(CRAWLER_SCRIPT, "beta"); // not in the map: the manager can't know of it
	await world.run(manager, "home", ["--once"]);
	assert.deepEqual(world.running("alpha").map((proc) => proc.filename), ["darknet/stasis.js"], "a stasis link in progress is left to finish");
	assert.equal(world.running("beta").length, 1);
	assert.deepEqual(Object.keys(JSON.parse(world.files.home[MAP_FILE])), ["alpha"], "a mapped server that no longer exists is dropped (and the vanished one didn't stop the restart)");
});

test("crawler reports become the map, the password files and the model summary, with each unsolved server's tries", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 }, alpha: {}, beta: {}, gamma: {} } });
	const send = (message) => world.port.push(JSON.stringify({ at: world.now, ...message }));
	const details = (modelId, passwordHint) => ({ modelId, passwordHint, passwordFormat: "numeric", data: "" });
	send({ kind: "server", host: "alpha", details: details("ZeroLogon", "none"), maxRam: 32 });
	send({ kind: "server", host: "beta", details: details("Mystery", "what is it"), maxRam: 16 });
	send({ kind: "server", host: "gamma", details: details("Mystery", "who knows"), maxRam: 16 });
	send({ kind: "password", host: "alpha", password: "" });
	send({ kind: "unsolved", host: "beta", model: "Mystery", hint: "what is it", data: "", attempts: [{ password: "0000", code: 401, message: "Unauthorized" }] });
	send({ kind: "unsolved", host: "gamma", model: "Mystery", hint: "who knows", data: "", attempts: [] });
	send({ kind: "password", host: "gamma", password: "4242" }); // another crawler solved it after one gave up
	send("not json at all");
	await world.run(manager, "home", ["--once"]);
	assert.deepEqual(Object.keys(JSON.parse(world.files.home[MAP_FILE])).sort(), ["alpha", "beta", "gamma"]);
	assert.equal(JSON.parse(world.files.home[MAP_FILE]).alpha.maxRam, 32, "the map keeps each server's RAM");
	assert.deepEqual(JSON.parse(world.files.home[HOME_PASSWORD_FILE]), { darkweb: "admin", alpha: "", gamma: "4242" }, "an empty password is a password");
	const summary = world.files.home[MODEL_SUMMARY_FILE];
	assert.match(summary, /ZeroLogon: 1\/1 opened/);
	assert.match(summary, /Mystery: 1\/2 opened, format numeric, e\.g\. "what is it"/);
	assert.match(summary, /Unsolved \(1\):\n {2}beta \(Mystery\): "what is it"\n {4}tried "0000": 401 Unauthorized/);
	assert.doesNotMatch(summary, /gamma \(/, "solved later: no longer listed as unsolved");
	assert.match(world.terminal.join("\n"), /recon pass done, 3 servers mapped/);
});

test("the summary counts phishes, caches and skipped logins by code, and the stasis note; old skips age out", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 } } });
	const send = (message) => world.port.push(JSON.stringify({ at: world.now, ...message }));
	send({ kind: "phish", host: "darkweb", success: true });
	send({ kind: "phish", host: "darkweb", success: false });
	send({ kind: "cache", host: "darkweb", success: true });
	send({ kind: "retry", host: "x", code: 408 });
	send({ kind: "retry", host: "y", code: 408 });
	send({ kind: "retry", host: "z", code: 351 });
	send({ kind: "retry", host: "old", code: 503, at: world.now - 11 * MIN });
	send({ kind: "stasis-skip", host: "alpha", mode: "link", free: 3, need: 13.65 });
	world.money = 0;
	await world.run(manager, "home", ["--once"]);
	const line = world.printed.find((row) => row.startsWith("INFO darknet:")) ?? "";
	assert.match(line, /1 phishes, 1 caches/, "only successful phishes and caches count");
	assert.match(line, /retrying \(10m\): 3 \(408 x2, 351 x1\)/, "skips over 10 minutes old are left out");
	assert.match(line, /\(last: alpha too small to link \(3\.0\/13\.7 GB free\)\)/);
});

test("the manager re-seeds darkweb when its crawler has died, every 10 seconds at most", async () => {
	const world = darknetWorld({ homeFiles, servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 } } });
	await world.run(manager, "home", [], { sleeps: 5 });
	assert.equal(execs(world).length, 1, "the first crawler");
	world.procs = world.procs.filter((proc) => proc.host !== "darkweb"); // it died
	await world.run(manager, "home", [], { sleeps: 15 });
	// the second run seeds once at start (the crawler is gone) and does not start a duplicate on its 10-second check
	assert.equal(execs(world).length, 2);
	assert.equal(world.running("darkweb", CRAWLER_SCRIPT).length, 1);
});

test("a failed stasis link reaches the terminal at once, once per note", async () => {
	const world = darknetWorld({
		homeFiles: { ...homeFiles, [MAP_FILE]: JSON.stringify({ alpha: { maxRam: 64 } }), [HOME_PASSWORD_FILE]: JSON.stringify({ alpha: "1" }) },
		servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64 }, alpha: { password: "1", maxRam: 64 } },
	});
	world.linked.push("alpha"); // a link already held, so the stasis pass has nothing of its own to say
	world.port.push(JSON.stringify({ kind: "stasis", host: "alpha", success: false, at: world.now }));
	await world.run(manager, "home", [], { sleeps: 30 });
	const lines = world.terminal.filter((row) => /stasis-linked \(last: stasis alpha failed\)/.test(row));
	assert.equal(lines.length, 1, `one terminal line for the failure:\n${world.terminal.join("\n")}`);
});

// ---- the crawler -----------------------------------------------------------------------------------------------------------

/** darkweb with a crawler's files and a session (as the manager leaves it), and its neighbours. */
function crawlFrom(neighbours, extra = {}) {
	const world = darknetWorld({
		servers: { darkweb: { ...DEFAULT_HINT, maxRam: 64, neighbours: Object.keys(neighbours), files: { ...homeFiles }, ...extra }, ...neighbours },
	});
	world.sessions.add("darkweb");
	return world;
}

test("the crawler reports its own server, opens each neighbour it can, saves and reports the password, and starts a crawler there", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT, maxRam: 32, blocked: 2 } });
	await world.run(crawler, "darkweb", [0, 0, 0]);
	assert.equal(world.servers.alpha.blocked, 2, "a recon crawler frees no RAM");
	const reports = world.reports();
	assert.deepEqual(reports.filter((r) => r.kind === "server").map((r) => r.host), ["darkweb", "alpha"]);
	assert.deepEqual(reports.find((r) => r.kind === "password"), { kind: "password", host: "alpha", password: "admin", at: world.now });
	assert.equal(JSON.parse(world.files.darkweb[PASSWORD_FILE]).alpha, "admin");
	assert.ok(CRAWLER_FILES.concat(PASSWORD_FILE).every((file) => file in world.files.alpha), "its code and the passwords go along");
	assert.deepEqual(execs(world).map((event) => [event.host, event.args]), [["alpha", [0, 0, 0]]], "the child inherits the flags");
});

test("a neighbour the hint can't open is reported unsolved with what was tried, and not tried again by this crawler", async () => {
	const world = crawlFrom({ alpha: { ...LOCKED, length: 5 } });
	const start = world.now;
	await world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 30 }); // earning: respreads after a minute
	assert.ok(world.now - start > 2 * MIN, "the run lasted past two re-checks");
	const unsolved = world.reports().filter((r) => r.kind === "unsolved");
	assert.equal(unsolved.length, 1, "reported once");
	assert.equal(unsolved[0].model, "ZeroLogon");
	assert.ok(unsolved[0].attempts.every((tried) => tried.code === 401), "each try with the server's answer");
	const tries = auths(world, "alpha").length;
	assert.ok(tries > 0);
	assert.equal(new Set(auths(world, "alpha").map((event) => event.guess)).size, tries, "no guess twice");
});

test("a server that doesn't answer 'wrong password' is retried on the next re-check, never marked unsolved", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT, reply: 408 } });
	await world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 3 });
	assert.deepEqual(world.reports().filter((r) => r.kind === "retry").map((r) => [r.host, r.code]), [["alpha", 408]]);
	assert.equal(world.reports().filter((r) => r.kind === "unsolved").length, 0);
	world.servers.alpha.reply = null; // the darknet settled
	await world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 15 });
	assert.ok(world.reports().some((r) => r.kind === "password" && r.host === "alpha"), "opened on a later pass");
});

test("a known password is reused without guessing; a stale one is cracked again and the new one reported", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT }, beta: { password: "0000", hint: "It still uses the factory default", format: "numeric" } });
	world.files.darkweb[PASSWORD_FILE] = JSON.stringify({ alpha: "admin", beta: "1111" });
	await world.run(crawler, "darkweb", [0, 0, 0]);
	assert.deepEqual(auths(world, "alpha").map((event) => event.guess), ["admin"]);
	assert.equal(auths(world, "beta")[0].guess, "1111", "the saved password first");
	assert.ok(world.reports().some((r) => r.kind === "password" && r.host === "beta" && r.password === "0000"));
	assert.equal(world.reports().filter((r) => r.kind === "password" && r.host === "alpha").length, 0, "nothing new to report for alpha");
	world.sessions.add("alpha");
	const again = world.events.length;
	await world.run(crawler, "darkweb", [0, 0, 0]);
	assert.equal(world.events.slice(again).filter((event) => event.kind === "auth" && event.host === "alpha").length, 0, "a session and a known password: no login at all");
});

test("a password another login used is read from the server's log and tried first", async () => {
	const world = crawlFrom({ alpha: { ...LOCKED } });
	world.logs.alpha.unshift(JSON.stringify({ code: 200, message: "Success", passwordAttempted: "93817" }));
	await world.run(crawler, "darkweb", [0, 0, 0]);
	assert.deepEqual(auths(world, "alpha").map((event) => event.guess), ["93817"]);
});

test("passwords of other servers are the last resort for a server whose hint gives nothing", async () => {
	const world = crawlFrom({ alpha: { ...LOCKED } });
	world.files.darkweb[PASSWORD_FILE] = JSON.stringify({ other: "93817", short: "12" });
	await world.run(crawler, "darkweb", [0, 0, 0]);
	const guesses = auths(world, "alpha").map((event) => event.guess);
	assert.equal(guesses.at(-1), "93817");
	assert.ok(!guesses.includes("12"), "only ones that fit the length");
	assert.ok(world.reports().some((r) => r.kind === "password" && r.host === "alpha"));
});

test("home, offline neighbours and ones gone since the probe are skipped quietly", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT, online: false } });
	world.servers.darkweb.neighbours.push("home", "vanished");
	await world.run(crawler, "darkweb", [0, 0, 0]);
	assert.deepEqual(world.reports().map((r) => r.kind), ["server"], "only darkweb itself");
	assert.equal(auths(world, "alpha").length, 0);
});

test("a crawler that doesn't fit beside an old phishing worker stops the worker and starts anyway", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT, maxRam: 16 } });
	world.files.alpha = { ...homeFiles };
	world.start(PHISH_SCRIPT, "alpha", [123], 2); // 7.3 GB of 16
	await world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 1 });
	assert.equal(world.running("alpha", PHISH_SCRIPT).length, 0);
	assert.equal(world.running("alpha", CRAWLER_SCRIPT).length, 1);
});

test("earning: phishing with every free thread, blocked RAM freed on opened neighbours pass by pass, caches opened and reported", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT, maxRam: 32, blocked: 4 } }, { files: { ...homeFiles, "a.cache": "" } });
	world.start(CRAWLER_SCRIPT, "darkweb", [1, 0, 0]); // this crawler itself
	await world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 3 });
	const phish = execs(world, PHISH_SCRIPT)[0];
	assert.equal(phish.host, "darkweb");
	assert.equal(phish.threads, Math.floor((64 - SCRIPT_RAM[CRAWLER_SCRIPT]) / SCRIPT_RAM[PHISH_SCRIPT]), "every thread the free RAM allows");
	assert.equal(world.servers.alpha.blocked, 0, "one reallocation on opening, then one a pass");
	assert.deepEqual(world.reports().filter((r) => r.kind === "cache").map((r) => [r.host, r.file, r.success]), [["darkweb", "a.cache", true]]);
	assert.ok(!("a.cache" in world.files.darkweb));
});

test("earning: a neighbour that drifts next to the crawler is opened on the next one-minute re-check, not before", async () => {
	const world = crawlFrom({ alpha: { ...DEFAULT_HINT } });
	world.addServer("beta", { ...DEFAULT_HINT });
	const run = world.run(crawler, "darkweb", [1, 0, 0], { sleeps: 20 }); // 20 passes of 5 s
	world.servers.darkweb.neighbours.push("beta");
	await run;
	assert.ok(world.reports().some((r) => r.kind === "password" && r.host === "beta"), "beta found on a re-check");
	const firstAt = world.reports().find((r) => r.host === "beta").at;
	assert.ok(firstAt - world.reports()[0].at > MIN, "only after the re-check interval");
});

test("stasis targets: a crawler on a wanted server hands its RAM to stasis.js", async () => {
	const world = crawlFrom({}, { maxRam: 64 });
	world.files.darkweb[STASIS_TARGET_FILE] = JSON.stringify(["darkweb"]);
	world.start(CRAWLER_SCRIPT, "darkweb", [1, 1, 0]);
	await world.run(crawler, "darkweb", [1, 1, 0], { sleeps: 3 });
	assert.ok(world.events.some((event) => event.kind === "spawn" && event.script === "darknet/stasis.js" && event.args[0] === "link"));
	assert.ok(world.reports().some((r) => r.kind === "stasis-start" && r.mode === "link"));
});
