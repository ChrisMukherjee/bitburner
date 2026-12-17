// Design: docs/startup.md
// @ts-check
import { loadConfig, USER_CONFIG_FILE, BITNODE_FILE, CHALLENGE_STATE_FILE } from "/utils/config.js";
import { retireChallenges } from "/utils/challenge.js";
import { getAllServers } from "/utils/get-all-servers.js";
import { nukeAllServers } from "/utils/nuke-all.js";
import { notify } from "/utils/notify.js";
import { reserveRoom, releaseRoom } from "/utils/ram-reserve.js";
import { singularityInfo } from "/utils/singularity.js";
// Mechanic folders: each one's "is there work for its manager?" check (see AGENTS.md).
import { gangReady } from "/gang/ready.js";
import { dnetReady } from "/darknet/ready.js";
import { bladeburnerReady, bladeburnerRunning } from "/bladeburner/ready.js";
import { sleevesReady } from "/sleeves/ready.js";
import { corpReady } from "/corp/ready.js";
import { pservReady } from "/pserv/ready.js";
import { nodeManagerReady, hashManagerReady } from "/hacknet/ready.js";
import { bitnodeMultsReady } from "/utils/sf5.js";
import { batcherReady, hackIsWorthless } from "/hack/ready.js";
import { bitnodeMults } from "/utils/bitnode-mults.js";
import { keptHacknetHosts } from "/utils/hacknet.js";
import { clearGates, homeRamReady, homeCoresReady, programsReady, backdoorReady, playerWorkReady, donateReady } from "/singularity/ready.js";

// Every script startup.js runs, in priority order: earlier entries get RAM first.
// A stage starts everything tagged with that stage or an earlier one.
//   oneShot:          runs one short pass (--once) and exits, so its RAM is only used for a moment.
//                     Started again when `ready` says so (e.g. the next purchase is affordable), at
//                     most every `every` ms, and only one one-shot at a time. Never "restarted".
//   restartOnNewArgs: if a copy with different args is running (anywhere), kill it first
//                     (otherwise two go bots would fight over the same board). One-shots do this too.
//   needRam:          GB to find (and reserve) when the script hands over to a bigger worker with ns.spawn.
//   homeOnly:         reads or writes data files on its own server, so it must run on home.
//   ready:            (ns, config) => false leaves it out this time. For a mechanic's manager,
//                     imported from its folder, so startup.js knows nothing about the mechanic.
//   earlyIf:          (ns, config) => true starts it at the "early" stage instead of its own (later) one.
//   first:            wins a tie among due one-shots (none has run yet, as right after a reset), so the
//                     player starts moving before the purchases and invites get their turn.
//   needsSF4:         needs the Singularity API (BitNode 4 or Source-File 4). Every script in
//                     singularity/ counts as this too; without the API they are all left out.
// Scripts listed in `startupSkip` in the config (config.js, data/config.json) are never started.
// Everything else may run on a rooted server when home is too small (see main below).
export const SCRIPTS = [
	// "start": a fresh BitNode or a small home. Only what earns money or levels, so the batcher gets
	// most of the free servers' RAM; everything else waits for the early stage (more home RAM).
	{ stage: "start", script: "singularity/upgrade-home-ram.js", args: ["--once"], oneShot: true, every: 10_000, ready: homeRamReady },
	{ stage: "start", script: "singularity/buy-programs.js", args: ["--once"], oneShot: true, every: 10_000, ready: programsReady },
	// With BitNode 5 or Source-File 5: saves the BitNode multipliers once per run for utils/bitnode-mults.js (6.35GB, for a moment).
	{ stage: "start", script: "tools/save-bitnode-mults.js", oneShot: true, every: 30_000, ready: bitnodeMultsReady },
	{ stage: "start", script: "hack/batcher.js", ready: batcherReady },
	// Invites and backdoors from the start, so CyberSec/NiteSec/Tian Di Hui need nobody at the keyboard.
	{ stage: "start", script: "singularity/join-factions.js", args: ["--once"], oneShot: true, every: 60_000 },
	{ stage: "start", script: "singularity/auto-backdoor.js", args: ["--once"], oneShot: true, every: 120_000, ready: backdoorReady },
	// player-work.js (32.5GB) fits nowhere below a 64GB home, so until then this 8.35GB pass (workers up to 12.1GB) moves the
	// player instead: the free course to studying.hackLevel, the gang invite where a gang only needs that (gang.startInvite),
	// then an openable port opener, then the best-paying crime for cash.
	{ stage: "start", until: "early", script: "singularity/player-work-start.js", oneShot: true, first: true, every: 60_000, needRam: 12.2 },
	// The one script that moves the player: study to studying.hackLevel, faction work to the real rep
	// goals, megacorp jobs in the gaps, Tian Di Hui and the wanted city group. A short pass every
	// minute (the game keeps the work going), until it posts that everything is done.
	{ stage: "early", script: "singularity/player-work.js", args: ["--once"], oneShot: true, first: true, every: 60_000, ready: playerWorkReady },
	// Without the Singularity API nothing backdoors or buys programs by itself: this tells you when to, once each.
	{ stage: "start", script: "tools/reminders.js", oneShot: true, every: 60_000, homeOnly: true, ready: (ns) => !singularityInfo(ns).available },
	// What the scripts lack in this run (Singularity, multipliers, Formulas.exe, Gang, Bladeburner) and what to do about it: printed once, listed in status.
	{ stage: "start", script: "tools/api-advice.js", oneShot: true, every: 600_000, homeOnly: true },
	// Mechanics, one folder each. Started only once their ready check says there is work.
	{ stage: "start", script: "gang/gang-manager.js", ready: gangReady },
	// Corporation (BitNode 3 or Source-File 3): created on seed money in BitNode 3, self-funded elsewhere once affordable. After
	// every corporation cycle the manager reads, plans and acts; every corporation call runs in one worker started with just the
	// RAM its functions cost, so the manager itself stays small.
	{ stage: "start", script: "corp/corp-manager.js", ready: corpReady },
	// Hacknet Servers: buys and upgrades them by payback and spends their hashes where they are worth most (docs/hacknet.md).
	{ stage: "start", script: "hacknet/hash-manager.js", ready: hashManagerReady },
	// Bladeburner (BitNode 6/7 or Source-File 6/7): the manager decides the state every 3 minutes, the pass plays
	// every 30 s while the state is "run"; player-work.js does the gym. One-shots, so their RAM is only held for a moment.
	{ stage: "early", script: "bladeburner/bb-manage.js", oneShot: true, every: 180_000, ready: bladeburnerReady },
	{ stage: "early", script: "bladeburner/bb-pass.js", oneShot: true, every: 30_000, ready: bladeburnerRunning },
	// Sleeves (BitNode 10 or Source-File 10): every minute the manager gives each sleeve its job and the shop buys sleeves, memory
	// and sleeve augmentations within the spending stage. One-shots, so their RAM is only held for a moment.
	{ stage: "early", script: "sleeves/sleeve-manager.js", oneShot: true, every: 60_000, ready: sleevesReady },
	{ stage: "early", script: "sleeves/sleeve-shop.js", oneShot: true, every: 60_000, ready: sleevesReady },
	// The route estimate (hacking or Bladeburner, hold or run) every 5 minutes; needs the Singularity API for the augmentation data.
	{ stage: "early", script: "bladeburner/node-eta.js", oneShot: true, every: 300_000, needsSF4: true, ready: bladeburnerReady },
	// Both keep $1m back for TOR and the port openers, so they buy nothing in the first minutes anyway.
	// Exits once every server is maxed; not started again until the next run (startup clears port 33).
	{ stage: "early", script: "pserv/pserv-manager.js", ready: pservReady },
	// Hacknet Nodes make money; with Hacknet Servers (BitNode 9, or Source-File 9) they make hashes and the hash manager takes
	// over from the start, since there hacknet is where the money comes from.
	{ stage: "early", script: "hacknet/hacknet-manager.js", ready: nodeManagerReady },
	// Destroys w0r1d_d43m0n once The Red Pill is installed and hacking/ports allow, then enters the next BitNode.
	{ stage: "early", script: "singularity/auto-destroy.js" },
	// Buys The Red Pill's rep with money once Daedalus has the favor for donations (otherwise it is ground by work).
	{ stage: "early", script: "singularity/donate-rep.js", oneShot: true, every: 120_000, homeOnly: true, ready: donateReady },
	// tools/track-income.js left out (2.7GB): the batcher, darknet and stock logs already show income. Run it by hand.
	{ stage: "early", script: "go/go-bot.js", args: ["--opponent", "Netburners"], restartOnNewArgs: true, until: "mid" },
	{ stage: "mid", script: "go/go-bot.js", args: ["--opponent", "The Black Hand"], restartOnNewArgs: true, until: "late" },
	{ stage: "mid", script: "contracts/solve-contracts.js", homeOnly: true },
	{ stage: "mid", script: "darknet/dnet-manager.js", homeOnly: true, ready: dnetReady },
	{ stage: "mid", script: "singularity/upgrade-home-cores.js", args: ["--once"], oneShot: true, every: 30_000, ready: homeCoresReady },
	// Spare RAM into weaken threads for hacking XP; yields to share-manager while it is sharing.
	{ stage: "mid", script: "hack/xp-farm.js" },
	// Last in mid: it only runs during faction work and only on RAM the batcher leaves free.
	{ stage: "mid", script: "share/share-manager.js", needsSF4: true },
	// Buys and installs augs by itself when the reset rule in buy-augs.js says so; startup.js comes
	// back afterwards. Add args: ["--dry"] to only log (restartOnNewArgs swaps a running copy).
	{ stage: "mid", script: "singularity/auto-reset.js", args: [], restartOnNewArgs: true, homeOnly: true },
	{ stage: "late", script: "go/go-bot.js", args: ["--opponent", "Daedalus"], restartOnNewArgs: true },
	// Where hacking pays nothing (BitNode 8) the stock market is the income, so it starts at the early stage (64GB home) instead of the late one.
	{ stage: "late", script: "stocks/stock-trader.js", args: ["--buy-4s", "--promote", 32], homeOnly: true, earlyIf: hackIsWorthless },
];
export const STAGES = ["start", "early", "mid", "late"];
// Printed at the end of the first pass when startup.js is run by hand (see the end of main).
const STATUS_SCRIPT = "/tools/status.js";
// Home RAM at which "auto" picks each stage: `startupStages` in the config.
// Scripts placed off home may use at most this share of the other rooted servers' RAM,
// so the batcher always keeps the rest for hack/grow/weaken threads.
const MAX_OFF_HOME_SHARE = 0.65;
// Key of startup.js's own room reservation (utils/ram-reserve.js).
const RESERVE_KEY = "startup.js";
// What is waiting and why (no room, missing file); read it with `cat data/startup-why.txt`.
const WHY_FILE = "data/startup-why.txt";

export const CONFIG = {
	passMs: 10_000,         // time between passes
	queueMs: 1_000,         // time between passes while one-shots are queued behind a running one (the first minute of a run)
	restartMinMs: 30_000,   // wait before restarting a script that stopped...
	restartMaxMs: 3_600_000, // ...doubling each time it stops again soon after starting, up to this
	longRunMs: 600_000,     // a script that ran this long before stopping gets the short wait again
	heavyShare: 0.2,        // a script that may leave home and needs this share of home's RAM or more tries other servers first
	starvedMs: 300_000,     // a `first` one-shot (player-work.js) that found no room this long may go past MAX_OFF_HOME_SHARE
	starvedToastMs: 900_000, // ...and one that found none this long says so in a toast, once per episode
};

/**
 * Starts the scripts for the current stage and stays running: each pass it starts what has become
 * ready (a new stage after a home upgrade, a gang, an affordable purchase), restarts scripts that
 * stopped, and runs the Singularity buyers as short one-shots.
 *   run /startup.js            pick the stage from home RAM (again on every pass)
 *   run /startup.js mid        stay on the mid stage
 *   run /startup.js --restart  also restart every script it manages that is already running,
 *                              so code synced since they started takes effect
 *   run /startup.js --once     one pass, then exit (the old behaviour)
 *   alias startup='run /startup.js'   (absolute path, so it works from any directory)
 *
 * Running it again replaces the copy that is running (not the scripts it started: those keep
 * their old code until --restart). At the "start" stage (home below
 * startupStages.early, e.g. a fresh BitNode) only the scripts that earn or level run, so the batcher
 * has RAM to hack with; the rest follow after a home upgrade.
 * Home first. When home is too small (a fresh 8GB start), it roots every server it can and
 * runs the script on a rooted server instead, copying the script and its imports there.
 * The free servers alone (n00dles, foodnstuff, joesguns, ...) have about 100GB.
 *
 * It is started after an augment install (auto-reset / install-augs) and, with
 * singularity/next-bitnode.js (run by auto-destroy.js), at the start of the next BitNode.
 */
/** @param {NS} ns */
export async function main(ns) {
	ns.disableLog("ALL");
	const flags = ns.flags([["restart", false], ["once", false]]);
	const requested = String(flags._[0] ?? "auto");
	if (requested !== "auto" && !STAGES.includes(requested)) {
		ns.tprint(`ERROR startup: unknown stage "${requested}". Use auto, ${STAGES.join(", ")}.`);
		return;
	}

	// Only one copy: this one replaces any that is running.
	for (const proc of ns.ps("home")) {
		if (proc.filename === ns.getScriptName() && proc.pid !== ns.pid) ns.kill(proc.pid);
	}
	// For loadConfig's per-BitNode settings (`bitnodes` in config.js). getResetInfo is already paid for below.
	// A challenge whose attempt was the run that just ended is over: switch it off before this run's config is read, and make the ones
	// named during that run for the next one apply now (utils/challenge.js).
	const runInfo = ns.getResetInfo();
	retireChallenges(ns, runInfo.lastNodeReset, runInfo.currentNode);
	ns.write(BITNODE_FILE, String(runInfo.currentNode), "w");
	// Costs 1GB (getResetInfo). Doesn't change during a run, so read once.
	const sf4 = singularityInfo(ns);
	// A new run (startup.js is started after every reset): every one-shot checks once again.
	clearGates(ns);
	releaseRoom(ns, RESERVE_KEY); // a replaced copy's reservation; this one posts its own when needed

	const state = newStartupState(sf4, flags.restart);

	while (true) {
		const result = runPass(ns, requested, state);
		if (flags.once) return;
		await ns.sleep(passDelay(result));
	}
}

/** Time to the next pass: queueMs while one-shots wait behind a running one (drains a fresh run's queue in seconds), else passMs. */
export function passDelay(result) {
	return result?.queued ? CONFIG.queueMs : CONFIG.passMs;
}

/** What runPass keeps between passes. sf4: singularityInfo(ns); restart: --restart was given. */
export function newStartupState(sf4, restart) {
	return {
		sf4,
		restart,
		firstPass: true,
		stage: "",
		daemons: new Map(),  // label -> { running, since, stoppedAt, wait }
		lastShot: new Map(), // label -> time a one-shot was last started
		reported: new Set(), // messages already printed (no room, missing file)
		starved: new Map(),  // label of a `first` one-shot with no room -> { since, told }
		reservedFor: null,   // label of the script room is reserved for off home
		whyText: null,       // last text written to WHY_FILE
	};
}

/** One pass: pick the stage, then start what should run and isn't. Returns { queued }: one-shots are waiting for the running one to finish. */
export function runPass(ns, requested, state) {
	const config = loadConfig(ns);
	const homeRam = ns.getServerMaxRam("home");
	const stage = requested === "auto"
		? STAGES.filter((name) => homeRam >= (config.startupStages[name] ?? Infinity)).pop()
		: requested;
	const level = STAGES.indexOf(stage);
	const mults = bitnodeMults(ns);
	const needsSingularity = (entry) => entry.needsSF4 || entry.script.startsWith("singularity/");
	const inStage = SCRIPTS.filter((entry) =>
		STAGES.indexOf(entry.earlyIf?.(ns, config) ? "early" : entry.stage) <= level &&
		(!entry.until || STAGES.indexOf(entry.until) > level) &&
		!config.startupSkip.includes(entry.script) &&
		!gatedByMultipliers(ns, state, config, mults, entry.script)
	);
	const wanted = inStage.filter((entry) => state.sf4.available || !needsSingularity(entry));
	const noSingularity = inStage.length - wanted.length;

	nukeAllServers(ns);
	// Servers we can run scripts on other than home. Darknet servers need sessions, so not those.
	const hosts = getAllServers(ns).filter((host) =>
		host !== "home" && host !== "darkweb" && ns.hasRootAccess(host) && ns.getServerMaxRam(host) > 0 && !ns.dnet.isDarknetServer(host)
	);
	let running = ["home", ...hosts].flatMap((host) => ns.ps(host).map((proc) => ({ ...proc, host })));
	const ourScripts = new Set(SCRIPTS.map((entry) => entry.script));

	// The multipliers can be saved after the batcher started (batcherReady stops waiting for them after 2 minutes). Once they say
	// hacking pays almost nothing, stop it so share and the XP farm get its RAM. hackWorth.enabled: false or mechanicGates.force
	// keeps it (hackIsWorthless is then false).
	if (hackIsWorthless(ns, config)) {
		const batchers = running.filter((proc) => proc.filename === "hack/batcher.js");
		for (const proc of batchers) ns.kill(proc.pid);
		if (batchers.length > 0) {
			running = running.filter((proc) => proc.filename !== "hack/batcher.js");
			notify(ns, "[startup]", "stopped hack/batcher.js: the BitNode multipliers say hacking pays almost nothing here (set hackWorth.enabled to false to hack anyway).", "warning");
		}
	}

	// --restart: stop every copy of our scripts once, so this pass starts them with the current code.
	if (state.restart) {
		for (const proc of running) if (ourScripts.has(proc.filename)) ns.kill(proc.pid);
		running = running.filter((proc) => !ourScripts.has(proc.filename));
		state.restart = false;
	}

	// Hacknet servers whose hashes are worth more than their RAM (hacknet/hash-manager.js) get nothing placed on them.
	const kept = keptHacknetHosts(ns);
	const placeHosts = hosts.filter((host) => !kept.has(host));
	const offHomeTotal = placeHosts.reduce((sum, host) => sum + ns.getServerMaxRam(host), 0);
	let offHomeUsed = running
		.filter((proc) => proc.host !== "home" && ourScripts.has(proc.filename))
		.reduce((sum, proc) => sum + ns.getScriptRam(proc.filename, proc.host) * proc.threads, 0);
	// A one-shot script running with other args is an older looping copy (from before it was a
	// one-shot, or started by hand): stop it, the one-shot takes over.
	for (const entry of SCRIPTS.filter((item) => item.oneShot)) {
		for (const proc of running) {
			if (proc.filename === entry.script && !sameArgs(proc.args, entry.args ?? [])) ns.kill(proc.pid);
		}
	}
	running = running.filter((proc) => ns.isRunning(proc.pid));
	// Only one one-shot at a time, so they never all want their RAM at once. Of those that are due,
	// the one that waited longest goes first, so one that is always ready can't starve the rest.
	const now = Date.now();
	const shotRunning = running.some((proc) => SCRIPTS.some((entry) => entry.oneShot && entry.script === proc.filename));
	// A script bigger than every server it may use can't start until RAM is bought (a Singularity script outside BitNode 4 at
	// SF4.1 or SF4.2, say). It must not be picked as "waited longest" over and over, or no other one-shot would ever run.
	const largestOff = Math.max(0, ...placeHosts.map((host) => ns.getServerMaxRam(host)));
	const neverFits = (entry) => Math.max(ns.getScriptRam(entry.script, "home"), entry.needRam ?? 0) > (entry.homeOnly ? homeRam : Math.max(homeRam, largestOff));
	const dueBase = wanted.filter((entry) => entry.oneShot &&
		!running.some((proc) => proc.filename === entry.script && sameArgs(proc.args, entry.args ?? [])) &&
		now - (state.lastShot.get(shotLabel(entry)) ?? 0) >= (entry.every ?? 0) &&
		(!entry.ready || entry.ready(ns, config)));
	const stuck = new Set(dueBase.filter(neverFits));
	const dueAll = dueBase.filter((entry) => !stuck.has(entry));
	const due = shotRunning ? [] : dueAll;
	const dueOrder = due.sort((first, second) =>
		(state.lastShot.get(shotLabel(first)) ?? 0) - (state.lastShot.get(shotLabel(second)) ?? 0) ||
		Number(Boolean(second.first)) - Number(Boolean(first.first)));
	// A one-shot with no room right now must not hold the queue: it would be "waited longest" on every pass and, never starting,
	// block every other one-shot for the rest of the run (a 32.5GB player-work.js on a 64GB home with 26GB of daemons: no
	// sleeves, faction goals, home upgrades or Bladeburner for 16 hours). So the first one that fits goes; when none does, the
	// first in line, which then asks for its room as before.
	const starvedFor = (entry) => entry.first && entry.oneShot && state.starved ? now - (state.starved.get(shotLabel(entry))?.since ?? now) : 0;
	const fitsNow = (entry) => {
		const need = Math.max(ns.getScriptRam(entry.script, "home"), entry.needRam ?? 0);
		return need <= freeRam(ns, "home") ||
			(!entry.homeOnly && (starvedFor(entry) >= CONFIG.starvedMs || offHomeUsed + need <= offHomeTotal * MAX_OFF_HOME_SHARE) && placeHosts.some((host) => need <= freeRam(ns, host)));
	};
	const nextShot = dueOrder.find(fitsNow) ?? dueOrder[0];
	// A `first` one-shot (player-work.js) with no room is timed from the first pass it found none, so it is not held to the
	// off-home share after starvedMs and says so after starvedToastMs. It is silent otherwise: before, it could go hours unnoticed.
	for (const entry of dueAll.filter((item) => item.first)) {
		const label = shotLabel(entry);
		if (fitsNow(entry)) { state.starved.delete(label); continue; }
		const episode = state.starved.get(label) ?? { since: now, told: false };
		state.starved.set(label, episode);
		if (!episode.told && now - episode.since >= CONFIG.starvedToastMs) {
			episode.told = true;
			const need = Math.max(ns.getScriptRam(entry.script, "home"), entry.needRam ?? 0);
			notify(ns, "[startup]", `${entry.script} (${ns.format.ram(need)}) has found no room for ${ns.format.time(now - episode.since)}, so the player's work (study, faction work, crime) is not being managed. See data/startup-why.txt for what is using the RAM.`, "warning");
		}
	}
	let shotStarted = false;

	const started = [], restarted = [], alreadyRunning = [], noRoom = [], missing = [];
	// The first script (by priority) that could run off home but found no room: room is reserved for it.
	let waiting = null;
	for (const entry of wanted) {
		const args = entry.args ?? [];
		const label = [entry.script, ...args].join(" ");
		const copies = running.filter((proc) => proc.filename === entry.script);
		const daemon = state.daemons.get(label);
		if (copies.some((proc) => sameArgs(proc.args, args))) {
			alreadyRunning.push(entry.script);
			if (!entry.oneShot && !daemon?.running) {
				state.daemons.set(label, { running: true, since: now, wait: daemon?.wait ?? CONFIG.restartMinMs });
			}
			continue;
		}
		// Not ready (e.g. it exited because it is done for this run): forget it quietly, so it gets
		// no "stopped" toast or retry timer, and starts fresh if it becomes ready again.
		if (!entry.oneShot && entry.ready && !entry.ready(ns, config)) {
			state.daemons.delete(label);
			continue;
		}
		// A daemon we saw running has stopped: wait a little before restarting it, longer each
		// time it stops again soon (many exit on purpose: nothing to buy, no API, all done).
		if (daemon?.running) {
			const ranFor = now - daemon.since;
			daemon.running = false;
			daemon.stoppedAt = now;
			daemon.wait = ranFor >= CONFIG.longRunMs ? CONFIG.restartMinMs : Math.min(daemon.wait * 2, CONFIG.restartMaxMs);
			if (ranFor >= CONFIG.longRunMs) {
				notify(ns, "[startup]", `${entry.script} stopped after ${ns.format.time(ranFor)}; restarting it in ${ns.format.time(daemon.wait)}.`, "warning");
			} else {
				ns.print(`[startup] ${entry.script} stopped; next try in ${ns.format.time(daemon.wait)}.`);
			}
		}
		if (daemon && !daemon.running && now - daemon.stoppedAt < daemon.wait) continue;

		if (stuck.has(entry) && ns.fileExists(entry.script, "home")) {
			const ramNeeded = Math.max(ns.getScriptRam(entry.script, "home"), entry.needRam ?? 0);
			const biggest = entry.homeOnly ? homeRam : Math.max(homeRam, largestOff);
			noRoom.push(noRoomLine(entry.script, ns.format.ram(ramNeeded), ramNeeded, ns.format.ram(biggest), biggest, needsSingularity(entry) ? state.sf4 : null));
			continue;
		}
		if (entry.oneShot && entry !== nextShot) continue;
		if (!ns.fileExists(entry.script, "home")) {
			missing.push(entry.script);
			continue;
		}
		if (entry.restartOnNewArgs) {
			for (const proc of copies) {
				ns.kill(proc.pid);
				if (proc.host !== "home") offHomeUsed -= ns.getScriptRam(proc.filename, proc.host) * proc.threads;
			}
		}

		// entry.needRam: a script that hands over to a bigger worker (ns.spawn) needs room for that worker.
		const ram = Math.max(ns.getScriptRam(entry.script, "home"), entry.needRam ?? 0);
		// A big script that may run off home goes there first (see CONFIG.heavyShare), so home keeps its room for
		// the scripts that must stay on it and for the planner exec'd on home.
		// A `first` one-shot that has found no room for starvedMs (player-work.js, which moves the player) is not held to the
		// off-home share: nothing else is worth more of the other servers than the one script that steers the run.
		const mayLeave = !entry.homeOnly && (starvedFor(entry) >= CONFIG.starvedMs || offHomeUsed + ram <= offHomeTotal * MAX_OFF_HOME_SHARE);
		const heavy = mayLeave && ram >= homeRam * CONFIG.heavyShare;
		let host = null;
		let triedOff = false;
		if (heavy) {
			triedOff = true;
			host = placeOffHome(ns, entry.script, args, ram, placeHosts);
			if (host) offHomeUsed += ram;
		}
		if (!host && ram <= freeRam(ns, "home") && ns.exec(entry.script, "home", 1, ...args) !== 0) {
			host = "home";
		} else if (!host && mayLeave && !triedOff) {
			host = placeOffHome(ns, entry.script, args, ram, placeHosts);
			if (host) offHomeUsed += ram;
		}
		// Room is only kept free for a script some server could hold: reserveRoom finds none for a bigger one, and the first
		// waiting script is the only one that gets a reservation.
		if (!host && mayLeave && ram <= largestOff) waiting ??= { label, ram };
		if (!host) {
			const largest = Math.max(homeRam, ...placeHosts.map((host) => ns.getServerMaxRam(host)));
			noRoom.push(noRoomLine(entry.script, ns.format.ram(ram), ram, ns.format.ram(largest), largest, needsSingularity(entry) ? state.sf4 : null));
			continue;
		}
		if (entry.oneShot) {
			state.lastShot.set(label, now);
			shotStarted = true;
			ns.print(`[startup] one-shot ${label}${host === "home" ? "" : ` [on ${host}]`}`);
			continue;
		}
		const where = host === "home" ? label : `${label} [on ${host}]`;
		(daemon ? restarted : started).push(where);
		state.daemons.set(label, { running: true, since: now, wait: daemon?.wait ?? CONFIG.restartMinMs });
	}

	// One reservation at a time, for the highest-priority script that is waiting, so the batcher
	// gives up as little RAM as possible (utils/ram-reserve.js; the batcher's RAM pool leaves it out).
	if (waiting) {
		const held = reserveRoom(ns, RESERVE_KEY, waiting.ram, placeHosts);
		if (held && waiting.label !== state.reservedFor) ns.print(`[startup] keeping ${ns.format.ram(waiting.ram)} free on ${held} for ${waiting.label}`);
		state.reservedFor = held ? waiting.label : null;
	} else if (state.reservedFor) {
		releaseRoom(ns, RESERVE_KEY);
		state.reservedFor = null;
	}

	writeWhy(ns, state, { noRoom, missing });
	report(ns, state, { stage, homeRam, noSingularity, started, restarted, alreadyRunning, noRoom, missing });
	state.firstPass = false;
	state.stage = stage;
	// A one-shot is in flight and another is due behind it: the caller polls fast until the queue is through.
	return { queued: (shotRunning || shotStarted) && dueAll.length > (shotStarted ? 1 : 0) };
}

/**
 * The "no room" entry for a script that could not start. When it is bigger than every server it can never start until RAM is bought
 * (not just "later"), and for a Singularity script the reason is usually the RAM multiplier outside BitNode 4: 16x at Source-File 4
 * level 1, 4x at level 2, 1x from level 3. `sf4` is singularityInfo() for a script that calls the Singularity API, else null.
 * @param {string} script @param {string} ramText @param {number} ram @param {string} largestText @param {number} largest
 * @param {{ ramMultiplier: number, level: number } | null} sf4
 */
export function noRoomLine(script, ramText, ram, largestText, largest, sf4) {
	const base = `${script} (${ramText})`;
	if (!(ram > largest)) return base;
	const why = sf4 && sf4.ramMultiplier > 1
		? `; Singularity calls cost ${sf4.ramMultiplier}x RAM at SF4.${sf4.level}, so it is ${sf4.ramMultiplier}x its size in BitNode 4; Source-File 4 level 3 brings it back to 1x`
		: "";
	return `${base} is bigger than every server (largest ${largestText}): it starts once one has that much RAM${why}`;
}

/** Keeps WHY_FILE up to date (written only when it changes): what could not start and what room is held for it. */
function writeWhy(ns, state, { noRoom, missing }) {
	const lines = [
		...noRoom.map((line) => `no room yet: ${line}`),
		...missing.map((file) => `missing file: ${file}`),
		...(state.reservedFor ? [`room is being kept free for: ${state.reservedFor}`] : []),
	];
	const text = lines.join("\n");
	if (text === state.whyText) return;
	state.whyText = text;
	ns.write(WHY_FILE, `${new Date().toLocaleTimeString()}\n${text || "nothing is waiting"}\n`, "w");
}

/** First pass: the full summary in the terminal. Later passes: only what changed. */
function report(ns, state, pass) {
	const { stage, homeRam, noSingularity, started, restarted, alreadyRunning, noRoom, missing } = pass;
	if (state.firstPass) {
		ns.tprint(`startup: stage "${stage}" on ${ns.format.ram(homeRam)} home; stays running to start the rest when ready`);
		if (noSingularity > 0) {
			ns.tprint(`  skipped ${noSingularity} Singularity scripts (need BitNode 4 or Source-File 4). ` +
				"Buy home RAM and programs yourself; the next stage starts by itself.");
		} else if (state.sf4.ramMultiplier > 1 && noRoom.length) {
			ns.tprint(`  note: Singularity calls cost ${state.sf4.ramMultiplier}x RAM at SF4.${state.sf4.level}, ` +
				"so some of these may wait for more home RAM.");
		}
		if (started.length) ns.tprint(`  started: ${started.join(", ")}`);
		if (alreadyRunning.length) ns.tprint(`  already running: ${[...new Set(alreadyRunning)].join(", ")}`);
		if (noRoom.length) ns.tprint(`  no room yet (starts once there is): ${noRoom.join(", ")}`);
		if (missing.length) ns.tprint(`  WARNING missing files: ${missing.join(", ")}`);
		for (const line of [...noRoom, ...missing]) state.reported.add(line);
		// Typed by hand (no parent script): finish with the one-screen status. The automatic starts
		// after a reset or a new BitNode skip it, so the terminal isn't flooded.
		if (ns.getRunningScript().parent === 0 && ns.fileExists(STATUS_SCRIPT, "home") &&
			ns.exec(STATUS_SCRIPT, "home") === 0) {
			ns.tprint(`  (no room on home for ${STATUS_SCRIPT} yet; type \`status\` once things settle)`);
		}
		return;
	}
	if (stage !== state.stage) notify(ns, "[startup]", `stage "${stage}" on ${ns.format.ram(homeRam)} home`, "info");
	if (started.length) notify(ns, "[startup]", `started ${started.join(", ")}`, "info");
	if (restarted.length) ns.print(`[startup] restarted ${restarted.join(", ")}`);
	for (const line of noRoom) {
		if (!state.reported.has(line)) ns.print(`[startup] no room yet: ${line}`);
	}
	for (const file of missing) {
		if (!state.reported.has(file)) notify(ns, "[startup]", `missing file ${file}`, "warning", true);
	}
	for (const line of [...noRoom, ...missing]) state.reported.add(line);
}

function shotLabel(entry) {
	return [entry.script, ...(entry.args ?? [])].join(" ");
}

function freeRam(ns, host) {
	return ns.getServerMaxRam(host) - ns.getServerUsedRam(host);
}

/** Runs the script on the rooted server with the least free RAM that still fits it. Returns the host or null. */
function placeOffHome(ns, script, args, ram, hosts) {
	const fitting = hosts
		.filter((host) => freeRam(ns, host) >= ram)
		.sort((first, second) => freeRam(ns, first) - freeRam(ns, second));
	const files = withImports(ns, script);
	// The player's own settings, so loadConfig sees them there too.
	for (const file of [USER_CONFIG_FILE, BITNODE_FILE, CHALLENGE_STATE_FILE]) if (ns.fileExists(file, "home")) files.push(file);
	for (const host of fitting) {
		if (!ns.scp(files, host, "home")) continue;
		if (ns.exec(script, host, 1, ...args) !== 0) return host;
	}
	return null;
}

/** The script plus every file it imports, followed recursively (read from home). */
function withImports(ns, script) {
	const found = new Set();
	const queue = [script];
	while (queue.length > 0) {
		const file = queue.pop().replace(/^\//, "");
		if (found.has(file)) continue;
		found.add(file);
		// Only real import/export lines count; "from ..." inside comments or messages is not a file.
		for (const match of ns.read(file).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"'\s]+\.js)["']/gm)) queue.push(match[1]);
	}
	return [...found];
}

function sameArgs(first, second) {
	return first.length === second.length && first.every((value, index) => String(value) === String(second[index]));
}

/**
 * True when a multiplier this script lives on (`mechanicGates` in the config) is below the minimum, so it isn't started
 * in this BitNode. Needs the saved BitNode multipliers; without them nothing is gated. `force` or `enabled: false`
 * in the config start it anyway. Says so once per script.
 */
function gatedByMultipliers(ns, state, config, mults, script) {
	const gates = config.mechanicGates;
	if (!gates?.enabled || !mults.known || gates.force?.includes(script)) return false;
	const low = (gates.gates?.[script] ?? []).filter((name) => mults.get(name) < gates.minMultiplier);
	if (!low.length) return false;
	const message = `${script} left out: ${low.map((name) => `${name} is ${mults.get(name)}`).join(", ")} in this BitNode (mechanicGates in the config; add it to mechanicGates.force to run it anyway).`;
	if (!state.reported.has(message)) {
		state.reported.add(message);
		ns.tprint(`startup: ${message}`);
	}
	return true;
}
