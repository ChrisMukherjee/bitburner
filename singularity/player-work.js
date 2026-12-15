// Design: docs/player-work.md
// @ts-check
import { postPass } from "/utils/pass-log.js";
import { loadConfig } from "/utils/config.js";
import { requireApi } from "/utils/api-advice.js";
import { singularityFromInfo } from "/utils/singularity.js";
import { notify } from "/utils/notify.js";
import { pickCourse, isCourse } from "/utils/study.js";
import { GYM_STATS, GYMS, GYM_CITY, GYM_CASH_SECONDS } from "/utils/gyms.js";
import { startHelper } from "/utils/start-helper.js";
import { postGate } from "/singularity/ready.js";
import { bladeburnerAccess, simulacrumInstalled } from "/utils/bladeburner.js";
import { graftingApiFromInfo, graftNote } from "/utils/grafting.js";
import { pickGraft } from "/singularity/graft-plan.js";
import { bladeburnerState, bladeburnerPlan, trainFloor, combatRoute, readBladeburner } from "/bladeburner/state.js";
import { COMBAT, COMBAT_CRIMES, UNFOCUSED, gymRates, crimeRates, bladeburnerTrainingRates, bonusSpeed, pickTraining } from "/utils/training.js";
import { bitnodeMults } from "/utils/bitnode-mults.js";
import { routeFocus, postRouteFocus, pickGoalFaction } from "/utils/route-focus.js";
import { daemonLevelFor } from "/utils/route-progress.js";
import { sleeveTrainFloor } from "/utils/sleeve-hold.js";
import { factionWorkOrder, goalFactions } from "/utils/faction-work.js";

// Ports the one-shot helpers write to (not imported: the static RAM check would charge their
// Singularity calls to this script too).
const GOALS_PORT = 23; // singularity/workers/faction-goals.js: rep goal per faction
const PLAN_PORT = 25;  // singularity/workers/city-plan.js: which city factions still sell something wanted
const GANG_PORT = 30;  // gang/workers/invite.js: crime or gym for the gang invite (BitNode 2)
const GRAFT_PORT = 46; // singularity/workers/graft-scan.js: the augmentations worth grafting (docs/grafting.md)
const TRAIN_PORT = 47; // singularity/workers/train-options.js: crime chances and the gym's hash bonus, for the training choice
const NEW_TOKYO = "New Tokyo";
const CRIME_INVITE_PORT = 39; // singularity/workers/crime-invites.js: the crime-faction invite to work on (Bladeburner route)
const AUG_PLAN_FILE = "data/aug-plan.json"; // buy-augs.js --plan: rep rates for the goals helper
// What one pass leaves for the next (goals, city plan, what was started or announced), so a
// --once pass can pick up where the last one stopped. Ports work from any server; a new run
// (aug install) starts from scratch.
const STATE_PORT = 35;
const GATE_KEY = "player-work"; // singularity/ready.js: { done } once every part is done this run

// City factions are worked only once joined, never waited for (the city part decides which to join).
const CITY_FACTIONS = ["Sector-12", "Aevum", "Chongqing", "New Tokyo", "Ishima", "Volhaven"];
// City invite rules (v3.0.0 FactionInfo.tsx): be in the faction's city with this much money.
const INVITE_MONEY = {
	"Sector-12": 15e6, "Aevum": 40e6, "Chongqing": 20e6, "New Tokyo": 20e6, "Ishima": 30e6, "Volhaven": 50e6,
};
// Tian Di Hui: hacking 50 and $1m while in Chongqing, New Tokyo or Ishima. Not a city faction,
// so it locks nobody out. Its Neuroreceptor Management Implant removes the penalty for unfocused work.
const TIAN_DI_HUI = {
	faction: "Tian Di Hui",
	city: "Chongqing",
	inviteCities: ["Chongqing", "New Tokyo", "Ishima"],
	minHacking: 50,
	minMoney: 1e6,
};

const CONFIG = {
	loopMs: 30_000,            // between passes when it loops (no --once)
	refreshMs: 10 * 60_000,    // re-read goals and city plan this often (catches augments bought meanwhile)
	travelCost: 200e3,
	goalsHelper: "singularity/workers/faction-goals.js",
	goalsImports: ["utils/config.js", "config.js", "utils/notify.js", "utils/aug-filter.js", "utils/income.js", "utils/income-curve.js", "utils/aug-price.js", "utils/stock-value.js", "utils/ports.js"],
	planHelper: "singularity/workers/city-plan.js",
	planImports: ["utils/config.js", "config.js", "utils/notify.js", "utils/aug-filter.js"],
	gangHelper: "gang/workers/invite.js",
	gangImports: ["utils/gang.js", "utils/gang-karma.js", "utils/forbid.js"],
	crimeInviteHelper: "singularity/workers/crime-invites.js",
	crimeInviteImports: ["utils/config.js", "config.js", "utils/notify.js", "utils/aug-filter.js"],
	graftScanHelper: "singularity/workers/graft-scan.js",
	graftScanImports: ["utils/config.js", "config.js", "utils/notify.js", "utils/aug-filter.js"],
	graftStartHelper: "singularity/workers/graft-start.js",
	graftStartImports: [],
	graftTryMs: 30 * 60_000,   // an augmentation the game refused to graft is left alone this long
	idleCrimeHelper: "singularity/workers/start-crime.js",
	idleCrimeImports: ["utils/notify.js"],
	gangRefreshMs: 2 * 60_000, // re-check the gang invite needs (and the best crime, as the stats grow) this often
	// Combat training (trainStep, docs/combat-training.md): the crime chances are asked again this often while a stat trains (they
	// grow with the stats), and trusted this long
	trainHelper: "singularity/workers/train-options.js",
	trainImports: ["utils/training.js"],
	trainRefreshMs: 2 * 60_000,
	trainInfoMaxMs: 10 * 60_000,
	bbTrainHelper: "bladeburner/workers/train.js",
	bbTrainImports: ["bladeburner/state.js"],
	// Bladeburner gym in the gaps (The Blade's Simulacrum installed): keep the running stat until it is this share above the
	// lowest, so the class doesn't swap every pass
	gymBand: 0.05,
};

/**
 * The one script that decides what the player does and where they are, so nothing fights over
 * the player's focus or flies them around behind another script's back. It replaces study.js,
 * faction-work.js, company-work.js, get-tian-di-hui.js and city-factions.js (now in archive/).
 *
 * Work, one at a time, in this order:
 *   0. Bladeburner (bladeburner/bb-manage.js posts its state on port 36): while it plays ("run") nothing else
 *      is started, unless The Blade's Simulacrum is installed: then the game keeps the Bladeburner action running
 *      alongside, and the steps below go on as usual (with the gym, for Bladeburner's chances, in the gaps). While the
 *      combat stats are too low ("train") the lowest goes to the gym first.
 *   1. Study: below studying.hackLevel (50), takes the free course (`studying` in the config) once
 *      and leaves the class alone. The class keeps running past the target until something
 *      better below takes over.
 *   2. Gang invite (BitNode 2, no gang yet): for gang.factions[0] (Slum Snakes), first the crime with the
 *      most expected karma per minute at the current chance (Homicide) until the karma is met, then the
 *      combat stats in the gym (gang.inviteGym; crimes otherwise); join-factions.js accepts the
 *      invite and gang/gang-manager.js creates the gang. Asked of gang/workers/invite.js every 2 minutes.
 *      Where a gang also needs karma -54,000 (Source-File 2, outside BitNode 2) that grind is slow, so it
 *      is done last, in step 4's gap, only when nothing else needs the player.
 *   2b. Crime-faction invite (Bladeburner route, `crimeFactions`): Tetrads, The Syndicate, Speakers for the Dead and
 *      the others sell most combat augments and want karma, kills, a city and combat levels. Asked of
 *      singularity/workers/crime-invites.js every 2 minutes: the crime with the most karma (or kills) per minute,
 *      then the flight to the faction's city once nothing else is missing (and a stay there for the invite); the combat
 *      levels go to the gym in step 4's gap.
 *   2d. The Covenant's invite (BitNode 10, `sleeves.hold`): while the sleeve shop (port 45) says its next sleeve is worth it and a
 *      combat skill is under 850, the lowest goes to the gym (covenantStep); join-factions.js accepts the invite, and the shop buys.
 *   2c. Grafting (BitNode 10 or Source-File 10, docs/grafting.md): the augmentations no joined faction sells, when they are worth it; with nothing
 *      else to do (step 4's gap), any wanted one. A graft in progress is never interrupted.
 *   3. Faction work (the kind it offers that earns the most rep, utils/faction-work.js, unless factionWork.workType names one)
 *      for the first joined faction (factionWork.order, then any other joined faction that offers work) still
 *      below its real rep goal, from singularity/workers/faction-goals.js on port 23: the highest rep needed
 *      among the augments worth buying there (utils/aug-filter.js) that this run can afford and reach
 *      within the reset rule's horizon, with the BitNode's rep-cost multiplier. When a faction reaches
 *      its goal, its work stops.
 *   4. Company work: when no faction needs rep, a companyWork.field job at the first megacorp
 *      whose faction you haven't joined, until its invite (companyWork.repNeeded). Asks for a
 *      promotion every pass. Left alone while you do faction work you started yourself.
 *
 * Route focus (utils/route-focus.js, `routeFocus.enabled`): every pass it works out what the hacking route waits for and posts
 * it on port 44. While it has a clear next step the gang invite (step 2) is left alone, and while hacking exp is what it waits
 * for, step 3 works for the joined faction whose augments are worth the most per missing rep instead of the first in the order.
 * hack/xp-farm.js, share/share-manager.js and sleeves/sleeve-manager.js read the same post. Design: docs/route-focus.md.
 *
 * Travel and joining, alongside the work:
 *   - Tian Di Hui first: once you have hacking 50 and $1.2m, flies to Chongqing and joins on the invite.
 *   - Then the city factions that still sell augments worth having, one rival group per run
 *     (`cities` in the config; plan from singularity/workers/city-plan.js on port 25): Sector-12 + Aevum
 *     (CashRoot, PCMatrix), then Chongqing (Neuregen) in a later run. Flies there once you have
 *     the invite money plus the $200k flight and joins only factions with something left to buy,
 *     never a rival. Says once (toast + terminal) which city invites not to accept by hand.
 *
 * The helpers (about 29GB and 17GB, for a moment) run on home, else on any rooted server with
 * room: at the start, after joining a faction, when a faction reaches its goal and every 10 minutes.
 * Until the goals helper has run once, no faction work happens (logged).
 * Exits once every part is done: hacking at the study target, Tian Di Hui joined, the city group
 * joined (or nothing wanted), every faction at its goal, every megacorp faction joined, and no
 * gang invite still to get. Then it posts that on port 33, so startup.js stops running it this run.
 *
 * Short passes: startup.js runs it with --once about every minute. Each pass decides, starts or
 * keeps the work and exits; the game keeps the work going, so its 29GB is only used for a moment.
 * What the next pass needs is kept on port 35. Each pass logs one line per part (work, travel)
 * saying what it did or why it did nothing. Without --once it loops every 30 seconds as before.
 *
 * Focus: work is focused (full speed, takes over the screen) until the Neuroreceptor Management
 * Implant is installed, then unfocused (no penalty any more, you keep the screen). The goals helper
 * reports whether it's installed; until it first runs, work is focused. Work already running
 * unfocused when the script starts is focused once, the first time the helper reports.
 *
 *   run singularity/player-work.js               focused until the implant is installed, then unfocused
 *   run singularity/player-work.js --once        one pass, then exit (how startup.js runs it)
 *   run singularity/player-work.js --focus       always focused
 *   run singularity/player-work.js --no-focus    always unfocused (80% speed without the implant)
 *   run singularity/player-work.js --study 100   study until hacking 100 instead of studying.hackLevel
 *   run singularity/player-work.js --no-company  never take megacorp jobs
 *   run singularity/player-work.js --plan        print the city plan and exit (travels and joins nothing)
 *
 * "playerFocus": true / false in the config does the same as --focus / --no-focus ("auto" = the default rule).
 */
/** @param {NS} ns */
export async function main(ns) {
	ns.disableLog("ALL");
	const flags = ns.flags([["focus", false], ["no-focus", false], ["study", 0], ["no-company", false], ["plan", false], ["once", false]]);
	const resetInfo = ns.getResetInfo();
	if (!requireApi(ns, "singularity", singularityFromInfo(resetInfo).available, resetInfo, loadConfig(ns))) return;

	if (flags.plan) {
		const plan = await refreshPlan(ns, loadConfig(ns).cities);
		if (!plan) ns.tprint(`No room right now for ${CONFIG.planHelper} (${ns.format.ram(ns.getScriptRam(CONFIG.planHelper))}).`);
		else printPlan(ns, plan, new Set(ns.getPlayer().factions));
		return;
	}

	const resetAt = resetInfo.lastAugReset; // state from before the last install is dropped
	const lastMessages = {};
	while (true) {
		const config = loadConfig(ns);
		const state = loadState(ns, resetAt);
		Object.assign(state, {
			config,
			focusForced: flags.focus || flags["no-focus"] || typeof config.playerFocus === "boolean",
			studyLevel: Number(flags.study) || config.studying.hackLevel,
			noCompany: flags["no-company"],
		});
		state.focus = flags.focus ? true : flags["no-focus"] ? false :
			typeof config.playerFocus === "boolean" ? config.playerFocus : state.focusAuto ?? true;

		const done = await onePass(ns, state);
		saveState(ns, state, resetAt);
		for (const [part, message] of Object.entries(done.messages)) {
			// A --once pass logs every line, so each pass's log says what it did or why it did nothing.
			if (flags.once || message !== lastMessages[part]) ns.print(message);
			lastMessages[part] = message;
		}
		if (flags.once) postPass(ns, ns.getScriptName(), Object.values(done.messages));
		if (done.all) {
			postGate(ns, GATE_KEY, { done: true });
			notify(ns, "[player-work]", "studied, joined and worked everything it can; done.", "success");
			return;
		}
		if (flags.once) return;
		await ns.sleep(CONFIG.loopMs);
	}
}

/** One pass: refresh what's due, then one travel step and one work step. Returns { messages, all }. */
async function onePass(ns, state) {
	const config = state.config;
	let player = ns.getPlayer();
	const order = goalFactions(config.factionWork.order, player.factions);
	const joinedKey = order.filter((faction) => player.factions.includes(faction)).join("|");
	const reached = state.lastGoalFaction && state.goals &&
		ns.singularity.getFactionRep(state.lastGoalFaction) >= state.goals[state.lastGoalFaction].rep;
	if (!state.goals || joinedKey !== state.goalsFor || reached || Date.now() - state.goalsAt >= CONFIG.refreshMs) {
		const fresh = await refreshGoals(ns, order);
		if (fresh) {
			Object.assign(state, { goals: fresh.goals, goalsAt: Date.now(), goalsFor: joinedKey });
			// Unfocused work is slower until the Neuroreceptor Management Implant is installed.
			if (fresh.focusPenalty !== undefined) state.focusAuto = fresh.focusPenalty;
			if (!state.focusForced && fresh.focusPenalty !== undefined) state.focus = fresh.focusPenalty;
			// Once per run: work started unfocused before this run (e.g. by an older version) is
			// focused too, since only new work would pick up state.focus.
			if (!state.focusChecked) {
				state.focusChecked = true;
				if (state.focus && ns.singularity.getCurrentWork() !== null) ns.singularity.setFocus(true);
			}
		}
	}
	state.routeState = currentFocus(ns, config, player);
	postRouteFocus(ns, state.routeState);
	if (!state.cityDone && (!state.plan || Date.now() - state.planAt >= CONFIG.refreshMs)) {
		const fresh = await refreshPlan(ns, config.cities);
		if (fresh) Object.assign(state, { plan: fresh, planAt: Date.now() });
	}

	if (!state.gangDone && Date.now() - state.gangAt >= CONFIG.gangRefreshMs) {
		const { factions, inviteCrimes: crimes, inviteGym: gym } = config.gang;
		const arg = JSON.stringify({ factions, crimes, gym: gym !== false, forbid: config.forbid ?? [] });
		// Once the gang faction is joined, startup.js starts gang/gang-manager.js by itself (gang/ready.js).
		const fresh = await runHelper(ns, CONFIG.gangHelper, CONFIG.gangImports, GANG_PORT, arg);
		if (fresh) Object.assign(state, { gang: fresh, gangAt: Date.now(), gangDone: !fresh.applies });
	}

	// The crime-faction invite (Bladeburner route only: these factions sell the combat augments it wants)
	if (config.crimeFactions?.enabled !== false && combatRoute(ns)) {
		if (Date.now() - (state.crimeInviteAt ?? 0) >= CONFIG.gangRefreshMs) {
			const arg = JSON.stringify({ factions: config.crimeFactions?.factions ?? [], crimes: config.crimeFactions?.crimes ?? null });
			const fresh = await runHelper(ns, CONFIG.crimeInviteHelper, CONFIG.crimeInviteImports, CRIME_INVITE_PORT, arg);
			if (fresh) Object.assign(state, { crimeInvite: fresh, crimeInviteAt: Date.now() });
		}
	} else state.crimeInvite = null;

	// Grafting candidates (BitNode 10 or Source-File 10): asked again every refresh, and right after a graft ends.
	if (config.grafting?.enabled !== false && graftingApiFromInfo(ns.getResetInfo())) {
		const current = ns.singularity.getCurrentWork();
		const grafting = current?.type === "GRAFTING";
		if (state.wasGrafting && !grafting) state.graftAt = 0;
		state.wasGrafting = grafting;
		// The reset rule reads this note (utils/grafting.js readGraftInProgress): an install would cancel the graft and lose its price.
		state.grafting = grafting ? graftNote(current.augmentation, state.graftTry, Date.now()) : null;
		if (Date.now() - (state.graftAt ?? 0) >= CONFIG.refreshMs) {
			const fresh = await runHelper(ns, CONFIG.graftScanHelper, CONFIG.graftScanImports, GRAFT_PORT);
			if (fresh) Object.assign(state, { graft: fresh, graftAt: Date.now() });
		}
	} else Object.assign(state, { graft: null, grafting: null });

	// The training choice's inputs (trainStep), while a pass in the last few minutes wanted a combat stat trained
	const training = Date.now() - (state.trainNeededAt ?? 0) < CONFIG.trainInfoMaxMs && config.combatTraining?.enabled !== false;
	if (training && Date.now() - (state.trainInfo?.time ?? 0) >= CONFIG.trainRefreshMs) {
		const fresh = await runHelper(ns, CONFIG.trainHelper, CONFIG.trainImports, TRAIN_PORT);
		if (fresh) state.trainInfo = fresh;
	}

	const trip = travelStep(ns, state, player);
	player = ns.getPlayer(); // a join or flight above changes factions, city and money
	state.holdCity = !!trip.hold; // waiting here for an invite: the gym doesn't fly away
	state.travelDone = !!trip.done;
	const work = workStep(ns, state, player);
	const route = state.routeState.phase === "none" ? {} : { route: `[route] ${state.routeState.phase}: ${state.routeState.reason}` };
	return { messages: { travel: trip.message, work: work.message, ...route }, all: trip.done && work.done };
}

/**
 * What the hacking route waits for now (utils/route-focus.js). The route is the estimate's verdict (port 36), else the config route
 * where Bladeburner exists, else hacking (it is the only way out). Reads only what this script already reads: the plan file
 * buy-augs.js --plan writes (Daedalus' invite requirements), the reset info (installed augments, BitNode) and the player.
 */
export function currentFocus(ns, config, player) {
	const info = ns.getResetInfo();
	let invite = null;
	try {
		const plan = JSON.parse(ns.read(AUG_PLAN_FILE));
		invite = plan.checkedAt >= info.lastAugReset ? plan.bitnode?.daedalusInvite ?? null : null;
	} catch {
		// no plan yet
	}
	const route = bladeburnerPlan(ns)?.route ?? (bladeburnerAccess(ns, config).available ? config.bladeburner?.route : "hacking");
	return routeFocus({
		enabled: config.routeFocus?.enabled !== false, route, hacking: player.skills.hacking, daemonLevel: daemonLevelFor(info.currentNode),
		daedalusJoined: player.factions.includes("Daedalus"), redPillInstalled: info.ownedAugs?.has("The Red Pill") ?? false, invite,
		have: { money: player.money, installed: info.ownedAugs?.size ?? 0, skills: player.skills },
	});
}

// --- State kept between passes (port 35) ---

/** What the last pass left, or a fresh start (first pass, or a new run since). */
function loadState(ns, resetAt) {
	let saved = null;
	try {
		saved = JSON.parse(ns.peek(STATE_PORT));
	} catch { /* none yet */ }
	const state = {
		focusAuto: null, focusChecked: false,
		studyStarted: false, studyAnnounced: false,
		goals: null, goalsAt: 0, goalsFor: "", lastGoalFaction: "", factionAnnounced: false,
		plan: null, planAt: 0, lastAnnounced: "", cityDone: false, cityMessage: "",
		gang: null, gangAt: 0, gangDone: false, gangCrime: false, gangGym: false, holdCity: false,
		crimeInvite: null, crimeInviteAt: 0, inviteCrime: false, travelDone: false,
		graft: null, graftAt: 0, graftTry: null, wasGrafting: false, grafting: null,
		trainInfo: null, trainNeededAt: 0, trainedBy: "",
	};
	if (saved?.resetAt !== resetAt) return state;
	const { planGroups, resetAt: _, ...rest } = saved;
	Object.assign(state, rest);
	if (planGroups) state.plan = toPlan(planGroups);
	return state;
}

/** Keeps what the next pass needs (not the config or the flags, which are read again). */
function saveState(ns, state, resetAt) {
	const { config, focus, focusForced, studyLevel, noCompany, plan, routeState, ...rest } = state;
	ns.clearPort(STATE_PORT);
	ns.writePort(STATE_PORT, JSON.stringify({ ...rest, planGroups: plan?.groups ?? null, resetAt }));
}

// --- Work: study, then gang-invite crimes, then faction work, then company work ---

/**
 * Works for a faction at the kind of work that earns it the most rep among those it offers (utils/faction-work.js), or the
 * configured factionWork.workType when the faction offers it. Some factions offer no hacking work (Slum Snakes, Tetrads), and
 * field work beats hacking once combat skills and charisma are high. A kind the game refuses is remembered and not asked for
 * again this run. Returns the work type started, or "" when the current work already is the best (or nothing was accepted).
 * @param {NS} ns
 */
export function factionWorkStep(ns, state, player, current, faction) {
	const sf15 = ns.getResetInfo().ownedSF.get(15) ?? 0;
	state.refusedWork ??= {};
	const types = factionWorkOrder(faction, state.config.factionWork.workType, player, { sf15 })
		.filter((type) => !state.refusedWork[`${faction}:${type}`]);
	if (current?.type === "FACTION" && current.factionName === faction && current.factionWorkType === types[0]) return "";
	for (const type of types) {
		if (current?.type === "FACTION" && current.factionName === faction && current.factionWorkType === type) return "";
		if (ns.singularity.workForFaction(faction, /** @type {Parameters<NS["singularity"]["workForFaction"]>[1]} */ (type), state.focus)) return type;
		state.refusedWork[`${faction}:${type}`] = true;
	}
	return "";
}

/** Starts or keeps the right kind of work. Returns { message, done }. */
export function workStep(ns, state, player) {
	const hacking = player.skills.hacking;
	const joined = new Set(player.factions);
	let current = ns.singularity.getCurrentWork();
	const { factionWork, companyWork, studying } = state.config;

	// A graft in progress is never interrupted: the game does not give its money back.
	if (current?.type === "GRAFTING") {
		return { message: `[graft] grafting ${current.augmentation}; every other step waits`, done: false };
	}

	if (state.studyStarted && !state.studyAnnounced && hacking >= state.studyLevel) {
		notify(ns, "[study]", `hacking ${hacking} reached. Faction or company work takes over; with none to do, the cash crime does (studying.idleCrime).`, "success");
		state.studyAnnounced = true;
	}

	// Which faction needs rep next.
	let goalFaction = "";
	let factionDone = false;
	let factionMessage = "";
	if (!state.goals) {
		factionMessage = `[faction-work] no room yet for ${CONFIG.goalsHelper} (${ns.format.ram(ns.getScriptRam(CONFIG.goalsHelper))}), so no rep goals; retrying`;
	} else {
		const goals = state.goals;
		// A city faction we haven't joined isn't waited for (its invite may never come).
		const open = goalFactions(factionWork.order, player.factions).filter((faction) => goals[faction]?.rep > 0 &&
			(joined.has(faction) ? ns.singularity.getFactionRep(faction) < goals[faction].rep : !CITY_FACTIONS.includes(faction)));
		factionDone = open.length === 0;
		goalFaction = pickGoalFaction(open.filter((faction) => joined.has(faction)), goals, (faction) => ns.singularity.getFactionRep(faction), !!state.routeState?.binding);
		if (factionDone) {
			factionMessage = "[faction-work] every faction has the rep for all its augments worth buying";
			if (!state.factionAnnounced) notify(ns, "[faction-work]", "every faction has the rep for all its augments worth buying.", "success");
		} else if (!goalFaction) {
			factionMessage = `[faction-work] no joined faction below its goal; waiting for invites (${open.join(", ")})`;
		}
		state.factionAnnounced = factionDone;
	}

	// Moving off a faction because its goal was reached: stop its work so we don't keep grinding it.
	if (!goalFaction && state.lastGoalFaction &&
		current?.type === "FACTION" && current.factionName === state.lastGoalFaction) {
		ns.singularity.stopAction();
		current = null;
	}
	state.lastGoalFaction = hacking >= state.studyLevel ? goalFaction : "";

	const companies = state.noCompany ? [] : companyWork.companies.filter((entry) =>
		!joined.has(entry.faction) && ns.singularity.getCompanyRep(entry.company) < companyWork.repNeeded);
	// Never done while Bladeburner is possible: bladeburner/bb-manage.js may ask for the gym or the whole player later.
	const done = hacking >= state.studyLevel && factionDone && companies.length === 0 && state.gangDone && !bladeburnerAccess(ns, state.config).available;

	// 0. Bladeburner (bladeburner/bb-manage.js posts its state): "run" = bb-pass.js plays, and anything else started
	// here would cancel its action, unless The Blade's Simulacrum is installed (then the game runs both: go on below);
	// "train" = the combat stats go to the gym first, before anything else.
	const bladeburner = bladeburnerState(ns);
	const alongside = bladeburner === "run" && simulacrumInstalled(ns);
	const crimeInvite = state.crimeInvite?.applies ? state.crimeInvite : null;
	if (bladeburner === "run" && !alongside) {
		// A flight doesn't stop the action, so the city an invite needs can still be reached
		const flight = crimeInvite ? inviteFlight(ns, state, player, crimeInvite, true) : null;
		return { message: `[bladeburner] playing: nothing else is started (see \`status\`)${flight ? `; ${flight}` : ""}`, done };
	}
	if (bladeburner === "train") {
		const trained = trainStep(ns, state, player, current, trainFloor(ns), "[bladeburner]");
		if (trained) return { message: trained, done };
	}

	// 1. Study.
	if (hacking < state.studyLevel) {
		return { message: studyStep(ns, state, player, current, studying), done };
	}
	// 2. Crime or gym for the gang invite (BitNode 2). Stopped once gang/workers/invite.js says they're no longer needed.
	// The slow karma grind outside BitNode 2 waits until nothing else needs the player (step 4).
	// Left alone while the hacking route has a clear next step (state.routeState, utils/route-focus.js): the gang's money and rep don't unlock it
	const invite = state.gang?.applies && (state.gang.crime || state.gang.gym) && !state.routeState?.skipSide ? state.gang : null;
	if (invite && !invite.slow) {
		const message = gangStep(ns, state, player, current, invite);
		if (message) return { message, done };
	}
	current = stopGangWork(ns, state, current, invite);
	// 2b. Crime-faction invite: karma or kills from crimes, then the city (the combat levels wait for step 4's gap).
	if (crimeInvite) {
		const message = crimeInviteStep(ns, state, player, current, crimeInvite);
		if (message) return { message: alongside ? `${message} (Bladeburner keeps playing)` : message, done };
	}
	current = stopInviteCrime(ns, state, current, crimeInvite);
	// 2d. Combat levels for The Covenant's invite (BitNode 10): sleeves/sleeve-shop.js says when its next sleeve is worth them.
	const covenant = covenantStep(ns, state, player, current);
	if (covenant) return { message: alongside ? `${covenant} (Bladeburner keeps playing)` : covenant, done: false };
	// 2c. Grafting what no joined faction sells (the work below can't get it), when it pays.
	const unreachable = graftStep(ns, state, player, false);
	if (unreachable) return { message: unreachable, done };
	// 3. Faction work.
	if (goalFaction) {
		const started = factionWorkStep(ns, state, player, current, goalFaction);
		if (started) notify(ns, "[faction-work]", `${started} work for ${goalFaction}`, "info");
		const goal = state.goals[goalFaction];
		const rep = ns.singularity.getFactionRep(goalFaction);
		return {
			message: `[faction-work] ${goalFaction}: ${ns.format.number(rep)} / ${ns.format.number(goal.rep)} rep (for ${goal.aug}, ${goal.count} augment(s) left there${goal.skipped ? `, ${goal.skipped} out of reach this run` : ""})${alongside ? " (Bladeburner keeps playing)" : ""}`,
			done,
		};
	}
	// 4. Company work, filling the gaps.
	if (companies.length === 0) {
		// Nothing needs the player: graft the best thing there is.
		const graft = graftStep(ns, state, player, true);
		if (graft) return { message: graft, done };
		if (invite && (!current || ["CLASS", "CRIME"].includes(current.type))) {
			const message = gangStep(ns, state, player, current, invite);
			if (message) return { message, done };
		}
		// The combat levels a crime-faction invite needs, then (Simulacrum) the lowest combat stat for Bladeburner's chances
		const gym = gapGym(ns, state, player, current, crimeInvite, alongside);
		if (gym) return { message: `${factionMessage}; ${gym}`, done };
		const idle = idleStep(ns, state, player, current);
		return { message: `${factionMessage}; ${state.noCompany ? "company work off (--no-company)" : "every megacorp faction is joined"}${idle ? `; ${idle}` : ""}`, done };
	}
	if (current?.type === "FACTION") {
		return { message: `[company-work] you're working for ${current.factionName} yourself; leaving it alone`, done };
	}
	const target = companies[0];
	const newJob = ns.singularity.applyToCompany(target.company, companyWork.field); // hire or promote
	if (newJob) ns.print(`[company-work] ${target.company}: now ${newJob}`);
	if (!(target.company in player.jobs) && !newJob) {
		const idle = idleStep(ns, state, player, current);
		return { message: `[company-work] ${target.company} won't hire you for ${companyWork.field} yet (needs more hacking or charisma)${idle ? `; ${idle}` : ""}`, done };
	}
	const working = current?.type === "COMPANY" && current.companyName === target.company;
	if (!working || newJob) ns.singularity.workForCompany(target.company, state.focus);
	const rep = ns.singularity.getCompanyRep(target.company);
	return { message: `[company-work] ${target.company}: ${ns.format.number(rep)} / ${ns.format.number(companyWork.repNeeded)} rep`, done };
}


/**
 * Starts grafting the best augmentation worth it (singularity/graft-plan.js), flying to New Tokyo first when the player has the
 * money for both. Returns the log line, or null when nothing is grafted now. `idle`: nothing else needs the player.
 * The graft itself is started by a one-shot (the Grafting API costs RAM); the next pass sees the work running.
 */
export function graftStep(ns, state, player, idle) {
	const rule = state.config.grafting;
	if (rule?.enabled === false || !state.graft?.candidates?.length || state.holdCity) return null;
	const tried = new Set(state.graftTry && Date.now() - state.graftTry.at < CONFIG.graftTryMs ? [state.graftTry.name] : []);
	const pick = pickGraft({ candidates: state.graft.candidates, cash: player.money, plannedCost: state.graft.plannedCost, idle, rule: rule ?? {}, tried });
	if (!pick) return null;
	if (player.city !== NEW_TOKYO) {
		if (player.money < pick.cost + CONFIG.travelCost || !ns.singularity.travelToCity(NEW_TOKYO)) return null;
	}
	if (startHelper(ns, CONFIG.graftStartHelper, CONFIG.graftStartImports, pick.name, state.focus) === 0) {
		return `[graft] no room for ${CONFIG.graftStartHelper} (${ns.format.ram(ns.getScriptRam(CONFIG.graftStartHelper))}); trying again next pass`;
	}
	state.graftTry = { name: pick.name, at: Date.now(), hours: pick.hours, cost: pick.cost };
	// Noted at once, so a reset check before the next pass already sees it (utils/grafting.js readGraftInProgress).
	state.grafting = graftNote(pick.name, state.graftTry, Date.now());
	const message = `grafting ${pick.name}: $${ns.format.number(pick.cost)}, about ${Math.round(pick.hours * 60)} minutes${idle ? "" : " (no joined faction sells it)"}${pick.entropyCost > 0 ? `, adds an Entropy stack (-${Math.round((1 - 0.98) * 100)}% to every multiplier)` : ""}`;
	notify(ns, "[graft]", message, "info");
	return `[graft] ${message}`;
}

/**
 * The combat levels The Covenant's invite asks for (850 in every combat skill), trained in the gym while
 * sleeves/sleeve-shop.js (port 45, utils/sleeve-hold.js) says its next sleeve is worth it. `sleeves.hold.enabled: false` stops it.
 * Returns the log line, or null when nothing is asked or every combat stat is already there (join-factions.js accepts the invite).
 */
export function covenantStep(ns, state, player, current) {
	const floor = sleeveTrainFloor(ns, state.config.sleeves?.hold);
	return floor > 0 ? trainStep(ns, state, player, current, floor, "[covenant]") : null;
}

/**
 * Raises every combat stat to the floor (Bladeburner's bladeburner/state.js trainFloor, the gang invite's, a crime faction's,
 * The Covenant's) the fastest way there is now (utils/training.js, docs/combat-training.md): the gym for the lowest stat, a
 * crime that feeds several of the stats still short, or Bladeburner's Training for all four. With The Blade's Simulacrum the
 * Training runs beside the player's work as well. `combatTraining.enabled: false` keeps the gym only.
 * Returns the log line, or null when no stat needs it.
 */
export function trainStep(ns, state, player, current, floor, tag) {
	const need = COMBAT.filter((stat) => player.skills[stat] < floor);
	if (need.length === 0) return null;
	state.trainNeededAt = Date.now(); // the options helper keeps refreshing while this is recent (onePass)
	const pick = trainingChoice(ns, state, player, need);
	const beside = pick.beside ? bladeburnerTraining(ns) : null;
	const short = `${need.length === 4 ? "every combat stat" : need.join(", ")} under ${floor}`;
	if (pick.method === "bladeburner") {
		const started = bladeburnerTraining(ns);
		if (started) {
			state.trainedBy = "bladeburner";
			return `${tag} ${started}: ${short}, ${pace(pick)}`;
		}
	}
	if (pick.method === "crime") {
		state.trainedBy = "crime";
		if (!(current?.type === "CRIME" && current.crimeType === pick.name)) {
			ns.singularity.commitCrime(/** @type {any} */ (pick.name), state.focus);
			notify(ns, tag, `${pick.name} to train ${short} (${pace(pick)})`, "info");
		}
		return `${tag} ${pick.name} trains ${short} (${pace(pick)})${beside ? `; ${beside}` : ""}`;
	}
	state.trainedBy = "gym";
	const gym = gymStep(ns, state, player, current, floor, tag);
	return gym && beside ? `${gym}; ${beside}` : gym;
}

/** "2.3x the gym's pace", or "no gym in reach" when the gym scores 0 this pass. */
function pace(pick) {
	return pick.gymScore > 0 ? `${pick.score.toFixed(1)}x the gym's pace` : "no gym in reach";
}

/**
 * What trainStep compares, from what the game says now: the best gym the cash allows (in this city, else the one it would fly
 * to), the crime chances and hash bonus from singularity/workers/train-options.js (port 47; until it has answered only the gym and
 * Training count), the player's exp multipliers, focus and the BitNode's CrimeExpGain, and Bladeburner's Training when
 * bladeburner/bb-manage.js says the player is a member and bb-pass.js isn't playing. Returns pickTraining's answer plus `beside`:
 * Training can also run next to the player's work (The Blade's Simulacrum).
 * @returns {ReturnType<typeof pickTraining> & { beside: boolean }}
 */
export function trainingChoice(ns, state, player, need) {
	const cityGyms = GYMS[player.city] ?? GYMS[GYM_CITY];
	const [, , gymExpMult] = cityGyms.find(([, cost]) => player.money >= cost * GYM_CASH_SECONDS) ?? cityGyms[cityGyms.length - 1];
	const info = state.trainInfo && Date.now() - (state.trainInfo.time ?? 0) < CONFIG.trainInfoMaxMs ? state.trainInfo : null;
	const gym = gymRates(player.mults, Number(gymExpMult), Number(info?.gymMult) || 1);
	if (state.config?.combatTraining?.enabled === false) return { method: "gym", name: "", score: 1, gymScore: 1, beside: false };
	const gymReachable = !!GYMS[player.city] || (!state.holdCity && player.money >= CONFIG.travelCost);
	const focusMult = state.focus || state.focusAuto === false ? 1 : UNFOCUSED;
	const crimeExpGain = info ? bitnodeMults(ns).get("CrimeExpGain") : 1;
	const crimes = info ? COMBAT_CRIMES.map(([name, time, exp]) => ({ name, rates: crimeRates(exp, time, info.chances?.[name], player.mults, crimeExpGain, focusMult) })) : [];
	// Training belongs to bb-pass.js while it plays ("run"); a stale post ("off") says nothing about membership
	const post = readBladeburner(ns);
	const bbState = post.member === true ? bladeburnerState(ns) : "off";
	const member = bbState !== "off" && bbState !== "run";
	const beside = member && simulacrumInstalled(ns);
	const bladeburner = member && !beside ? bladeburnerTrainingRates(player.mults, bonusSpeed(Number(post.bonusMs) || 0, CONFIG.trainRefreshMs)) : null;
	return { ...pickTraining({ need, gym, gymReachable, crimes, bladeburner }), beside };
}

/** Starts (or keeps) Bladeburner's Training through bladeburner/workers/train.js. Returns a short line, or null without room for it. */
function bladeburnerTraining(ns) {
	if (startHelper(ns, CONFIG.bbTrainHelper, CONFIG.bbTrainImports) === 0) return null;
	return "Bladeburner Training";
}

/**
 * Trains the lowest combat stat in the gym until every one reaches the floor (Bladeburner's bladeburner/state.js
 * trainFloor, or the gang invite's): the best gym in this city, else flies to Sector-12, unless the travel step is
 * waiting here for a faction invite (state.holdCity). Returns the log line, or null when no stat needs it.
 */
export function gymStep(ns, state, player, current, floor, tag) {
	const [stat, gymType] = GYM_STATS.slice().sort((first, second) => player.skills[first[0]] - player.skills[second[0]])[0];
	if (player.skills[stat] >= floor) return null;
	// Keep a gym class that is running for a stat still below the floor, so the lowest stat changing doesn't swap it every pass.
	const running = String(current?.classType ?? "").toUpperCase();
	const runningStat = GYM_STATS.find(([, type, className]) => running === className || running === type.toUpperCase())?.[0];
	// ...unless cash now pays for a better gym than the one running (exp is x10 at Powerhouse vs x1 at Iron Gym).
	const cityGyms = GYMS[player.city] ?? GYMS[GYM_CITY];
	const betterGym = cityGyms.find(([, cost]) => player.money >= cost * GYM_CASH_SECONDS)?.[0];
	const upgradeGym = !!betterGym && !!current?.location && current.location !== betterGym && GYMS[player.city] !== undefined;
	if (current?.type === "CLASS" && runningStat && player.skills[runningStat] < floor && !upgradeGym) {
		return `${tag} training ${runningStat} (${Math.floor(player.skills[runningStat])} / ${floor})`;
	}
	if (!GYMS[player.city]) {
		if (state.holdCity) return `${tag} no gym in ${player.city}; staying here for a faction invite first`;
		if (player.money < CONFIG.travelCost || !ns.singularity.travelToCity(GYM_CITY)) {
			return `${tag} waiting to fly to ${GYM_CITY} for the gym ($${ns.format.number(CONFIG.travelCost)})`;
		}
	}
	const gyms = GYMS[GYMS[player.city] ? player.city : GYM_CITY];
	const [gym] = gyms.find(([, cost]) => player.money >= cost * GYM_CASH_SECONDS) ?? gyms[gyms.length - 1];
	if (!ns.singularity.gymWorkout(gym, gymType, state.focus)) return `${tag} ${gym} refused ${stat}, will retry`;
	notify(ns, tag, `training ${stat} at ${gym} (now ${Math.floor(player.skills[stat])} / ${floor})`, "info");
	return `${tag} training ${stat} at ${gym}`;
}

/**
 * Past the study target with nothing for the player to do (no faction below its rep goal that is joined, no company
 * that will hire): the free class would otherwise run on, and a gap of many minutes costs cash for the home upgrades.
 * Stops it and commits the best-paying crime (singularity/workers/start-crime.js, which picks by chance x money / time).
 * Left alone: the paid course (cash is no longer scarce, and its hacking exp is worth more than the crime), any work
 * other than a class or nothing, and a crime already running. Faction or company work replaces the crime by itself
 * once it becomes available. `studying.idleCrime: false` keeps the class. Returns a log line, or null when it did nothing.
 */
export function idleStep(ns, state, player, current) {
	const { studying } = state.config;
	if (studying.idleCrime === false) return null;
	if (current && current.type !== "CLASS") return null;
	if (isCourse(current, studying.paidCourse)) return null;
	if (player.skills.hacking < state.studyLevel) return null;
	const pid = startHelper(ns, CONFIG.idleCrimeHelper, CONFIG.idleCrimeImports, state.focus);
	if (pid === 0) return "[idle] nothing else to do, but no room yet for the cash crime; retrying";
	return "[idle] nothing else to do: crime for cash until faction or company work opens up";
}

/**
 * What gang/workers/invite.js asked for: the gym for the combat stats, else its crime (which repeats until other
 * work replaces it). The crime also stands in for the gym while the travel step waits for an invite in a city
 * without one. Returns the log line, or null when there's nothing to do (the stats got there since it asked).
 */
function gangStep(ns, state, player, current, invite) {
	const needs = `needs ${invite.missing.join(", ")}`;
	if (invite.gym && (GYMS[player.city] || !state.holdCity || !invite.crime)) {
		const trained = trainStep(ns, state, player, current, invite.gym, "[gang-invite]");
		if (trained) state.gangGym = true;
		return trained && `${trained} for the gang: ${needs}`;
	}
	if (!invite.crime) return null;
	if (!(current?.type === "CRIME" && current.crimeType === invite.crime)) {
		ns.singularity.commitCrime(invite.crime, state.focus);
		state.gangCrime = true;
	}
	// (An answer posted by an older invite.js has no rate; the next refresh brings one.)
	const sign = invite.gain === "karma" ? "-" : "+";
	const expected = typeof invite.rate === "number"
		? ` (${Math.round(100 * invite.chance)}% success, ${sign}${ns.format.number(invite.rate)} ${invite.gain}/min expected)` : "";
	return `[gang-invite] ${invite.crime} for the gang${expected}${invite.slow ? ", karma grind when nothing else needs you" : ""}: ${needs}`;
}

/** Stops a gang crime or gym class this script started once the gang asks for nothing. Returns the current work. */
function stopGangWork(ns, state, current, invite) {
	if (invite) return current;
	const running = String(current?.classType ?? "").toUpperCase();
	const gymRunning = current?.type === "CLASS" && GYM_STATS.some(([, type, className]) => running === className || running === type.toUpperCase());
	const trainingCrime = state.trainedBy === "crime" && current?.type === "CRIME"; // trainStep's pick for the gang's combat levels
	const stop = (state.gangCrime && current?.type === "CRIME") || (state.gangGym && (gymRunning || trainingCrime));
	state.gangCrime = false;
	state.gangGym = false;
	if (!stop) return current;
	ns.singularity.stopAction();
	return null;
}

/**
 * Step 2b, the crime-faction invite (singularity/workers/crime-invites.js): the crime with the most karma (or kills) per minute
 * while either is missing; once only the city is left, the flight there (inviteFlight). The combat levels are trained in the
 * gaps (gapGym). Returns the log line, or null when no crime is needed (the work steps below go on).
 */
function crimeInviteStep(ns, state, player, current, inv) {
	const flight = inviteFlight(ns, state, player, inv, false);
	if (!inv.crime) return null;
	if (!(current?.type === "CRIME" && current.crimeType === inv.crime)) ns.singularity.commitCrime(inv.crime, state.focus);
	state.inviteCrime = true;
	const per = inv.gain === "karma" ? `-${ns.format.number(inv.rate)} karma/min` : `${ns.format.number(inv.rate)} kills/min`;
	return `[crime-invite] ${inv.crime} for ${inv.faction} (${Math.round(100 * inv.chance)}% success, ${per} expected): needs ${inv.missing.join(", ")}` +
		(flight ? `; ${flight}` : "");
}

/**
 * The city part of a crime-faction invite, once nothing but the city (and money) is missing: fly there, then stay
 * (state.holdCity, so the gym doesn't fly away) until join-factions.js accepts the invite. Waits while the travel step
 * still needs the player somewhere (Tian Di Hui, a city faction group). `quiet` = only a flight, no hold (Bladeburner plays).
 * Returns a log line, or null when there's nothing to do.
 */
export function inviteFlight(ns, state, player, inv, quiet) {
	if (inv.crime || inv.gym > 0 || !state.travelDone) return null;
	const city = inv.city ?? player.city; // null: already in a right city
	if (player.city === city) {
		if (!quiet) state.holdCity = true;
		return `[crime-invite] in ${city}, waiting for the ${inv.faction} invite${inv.missing.length ? ` (${inv.missing.join(", ")})` : ""}`;
	}
	if (player.money < CONFIG.travelCost || !ns.singularity.travelToCity(city)) return `[crime-invite] waiting to fly to ${city} for ${inv.faction}`;
	if (!quiet) state.holdCity = true;
	notify(ns, "[crime-invite]", `flew to ${city} for the ${inv.faction} invite`, "info");
	return `[crime-invite] flew to ${city} for the ${inv.faction} invite`;
}

/** Stops a crime step 2b started once the invite needs no crime any more. Returns the current work. */
function stopInviteCrime(ns, state, current, inv) {
	if (inv?.crime) return current;
	const stop = state.inviteCrime && current?.type === "CRIME";
	state.inviteCrime = false;
	if (!stop) return current;
	ns.singularity.stopAction();
	return null;
}

/**
 * The gap after faction and company work: the combat levels a crime-faction invite needs, then, with The Blade's Simulacrum
 * installed, the lowest combat stat for Bladeburner's success chances (a class runs on until it is CONFIG.gymBand above the
 * new lowest). Leaves work the player started alone (anything but a class or a crime). Returns the log line or null.
 */
function gapGym(ns, state, player, current, inv, alongside) {
	if (current && !["CLASS", "CRIME"].includes(current.type)) return null;
	if (inv?.gym > 0) {
		const trained = trainStep(ns, state, player, current, inv.gym, "[crime-invite]");
		if (trained) return `${trained} for ${inv.faction}`;
	}
	if (!alongside) return null;
	if (isCourse(current, state.config.studying.paidCourse)) return null;
	const lowest = Math.min(...GYM_STATS.map(([stat]) => player.skills[stat]));
	const trained = trainStep(ns, state, player, current, Math.floor(lowest * (1 + CONFIG.gymBand)) + 1, "[bladeburner]");
	return trained && `${trained} for Bladeburner's chances (alongside its actions)`;
}

/** Starts the class once (flying to its city if needed); after that leaves the player's work alone. */
function studyStep(ns, state, player, current, studying) {
	const target = `hacking ${player.skills.hacking} < ${state.studyLevel}`;
	const course = pickCourse(studying, player.money);
	const upgrade = course !== studying.course && isCourse(current, studying.course); // cash now covers the paid course
	if (current?.type === "CLASS" && !upgrade) {
		state.studyStarted = true;
		return `[study] ${target}, studying`;
	}
	if (state.studyStarted && !upgrade) return `[study] ${target}, but the class was stopped; leaving your work alone`;
	if (player.city !== studying.city) {
		if (player.money < CONFIG.travelCost) return `[study] ${target}; waiting for $${ns.format.number(CONFIG.travelCost)} to fly to ${studying.city}`;
		if (!ns.singularity.travelToCity(studying.city)) return `[study] flight to ${studying.city} failed, will retry`;
	}
	if (!ns.singularity.universityCourse(studying.university, course, state.focus)) {
		return `[study] couldn't start ${course} at ${studying.university}, will retry`;
	}
	state.studyStarted = true;
	return `[study] studying ${course} until hacking ${state.studyLevel}`;
}

// --- Travel and joining: Tian Di Hui, then the city factions ---

/** One step towards Tian Di Hui, then the city group. Returns { message, done }. */
function travelStep(ns, state, player) {
	const joined = new Set(player.factions);
	const tdh = TIAN_DI_HUI;
	if (!joined.has(tdh.faction)) {
		if (ns.singularity.joinFaction(tdh.faction)) {
			notify(ns, "[tdh]", `joined ${tdh.faction}`, "success");
			return { message: `[tdh] joined ${tdh.faction}`, done: false };
		}
		let message;
		let hold = false;
		if (tdh.inviteCities.includes(player.city)) {
			message = `[tdh] in ${player.city}, waiting for the invite (keep $1m and hacking ${tdh.minHacking})`;
			hold = true;
		} else if (player.skills.hacking < tdh.minHacking) {
			message = `[tdh] waiting for hacking ${tdh.minHacking} (now ${player.skills.hacking})`;
		} else if (player.money < tdh.minMoney + CONFIG.travelCost) {
			message = `[tdh] waiting for $${ns.format.number(tdh.minMoney + CONFIG.travelCost)}`;
		} else if (ns.singularity.travelToCity(tdh.city)) {
			message = `[tdh] flew to ${tdh.city}`;
			hold = true;
		} else {
			message = `[tdh] flight to ${tdh.city} failed, will retry`;
		}
		return { message, done: false, hold };
	}
	if (state.cityDone) return { message: state.cityMessage, done: true };
	const plan = state.plan;
	if (!plan) {
		return { message: `[city] no room yet for ${CONFIG.planHelper} (${ns.format.ram(ns.getScriptRam(CONFIG.planHelper))}); retrying`, done: false };
	}

	const wanted = (group) => group.factions.filter((faction) => plan.needs(group, faction).length > 0);
	const lockedIndex = plan.groups.findIndex((group) => group.factions.some((faction) => joined.has(faction)));
	// A join can't be undone this run, and what the augments are worth follows the Bladeburner route (utils/config.js).
	// While Bladeburner is starting up, training or playing without a committed combat route, those weights are
	// temporary: pick no group yet (a group already joined stays). "hold" means the estimate chose hacking (or
	// Bladeburner isn't worth it right now), so that case is settled.
	const bladeburner = bladeburnerState(ns);
	if (lockedIndex < 0 && ["boot", "train", "run"].includes(bladeburner) && !bladeburnerPlan(ns)) {
		return { message: `[city] waiting: Bladeburner is "${bladeburner}" and the route estimate isn't in yet, so the augment values aren't settled`, done: false };
	}
	const groupIndex = lockedIndex >= 0 ? lockedIndex : plan.groups.findIndex((group) => wanted(group).length > 0);
	state.lastAnnounced = announcePlan(ns, plan, groupIndex, joined, wanted, state.lastAnnounced);

	if (groupIndex < 0) {
		state.cityDone = true;
		state.cityMessage = "[city] no city faction sells anything you still want; done.";
		return { message: state.cityMessage, done: true };
	}
	const group = plan.groups[groupIndex];
	const todo = wanted(group).filter((faction) => !joined.has(faction));
	if (todo.length === 0) {
		state.cityDone = true;
		const next = plan.groups.findIndex((other, index) => index !== groupIndex && wanted(other).length > 0);
		state.cityMessage = `[city] joined everything wanted in ${group.factions.join(" + ")}` +
			(next >= 0 ? `; once its augments are bought, a later run goes for ${wanted(plan.groups[next]).join(" + ")}.` : ".");
		return { message: state.cityMessage, done: true };
	}
	const message = pursue(ns, player, todo, plan, group);
	if (message.startsWith("[city] joined")) state.planAt = 0; // refresh: the next faction or group may change
	return { message, done: false, hold: todo.includes(ns.getPlayer().city) };
}

/** One step towards the first faction in todo: join it, fly there, or say what we wait for. */
function pursue(ns, player, todo, plan, group) {
	for (const faction of todo) {
		if (ns.singularity.joinFaction(faction)) {
			notify(ns, "[city]", `joined ${faction}`, "success");
			return `[city] joined ${faction} (for ${plan.needs(group, faction).join(", ")})`;
		}
	}
	const faction = todo[0];
	const augs = plan.needs(group, faction).join(", ");
	const needed = INVITE_MONEY[faction];
	if (player.city === faction) {
		return `[city] in ${faction}, waiting for the invite (needs $${ns.format.number(needed)} on hand; for ${augs})`;
	}
	if (player.money < needed + CONFIG.travelCost) {
		return `[city] next: ${faction} for ${augs}; waiting for $${ns.format.number(needed + CONFIG.travelCost)} (invite + flight)`;
	}
	return ns.singularity.travelToCity(faction)
		? `[city] flew to ${faction}, waiting for the invite (for ${augs})`
		: `[city] flight to ${faction} failed, will retry`;
}

/**
 * Says which city invites to accept this run (toast + terminal line, since a wrong click by hand
 * locks out the rival group). Only when the plan changes; returns the new key.
 */
function announcePlan(ns, plan, groupIndex, joined, wanted, lastKey) {
	const allCities = plan.groups.flatMap((group) => group.factions);
	let key;
	let message;
	if (groupIndex < 0) {
		key = "none";
		message = "City plan: no city faction sells anything you still want, so join-factions.js accepts any city invite (for the favor).";
	} else {
		const group = plan.groups[groupIndex];
		const want = wanted(group);
		const todo = want.filter((faction) => !joined.has(faction));
		if (todo.length === 0) return lastKey; // already joined everything wanted: nothing to decide
		const augs = want.flatMap((faction) => plan.needs(group, faction));
		const avoid = allCities.filter((faction) => !group.factions.includes(faction) && !joined.has(faction));
		key = `${groupIndex}|${todo.join(",")}`;
		message = `City plan: ${want.join(" + ")} (${augs.join(", ")}); player-work.js joins them for you.` +
			(avoid.length ? ` Don't accept ${avoid.join(", ")} this run (rivals).` : "");
	}
	if (key !== lastKey) notify(ns, "[city]", message, "info", true);
	return key;
}

function printPlan(ns, plan, joined) {
	const wanted = (group) => group.factions.filter((faction) => plan.needs(group, faction).length > 0);
	const lockedIndex = plan.groups.findIndex((group) => group.factions.some((faction) => joined.has(faction)));
	const groupIndex = lockedIndex >= 0 ? lockedIndex : plan.groups.findIndex((group) => wanted(group).length > 0);
	ns.tprint("City plan (augments still wanted that only a city sells):");
	plan.groups.forEach((group, index) => {
		const tag = index === lockedIndex ? " [joined this run]" : index === groupIndex ? " [next]" : "";
		const parts = group.factions.map((faction) => {
			const augs = plan.needs(group, faction);
			return `${faction}: ${augs.length ? augs.join(", ") : "-"}`;
		});
		ns.tprint(`  ${index + 1}. ${parts.join("  |  ")}${tag}`);
	});
}

// --- Helpers that run for a moment on home, else on any server with room ---

/** Runs singularity/workers/faction-goals.js and returns its goals, or null if it couldn't run. */
async function refreshGoals(ns, order) {
	// Rep rates from buy-augs.js --plan (auto-reset), so the helper can drop augments whose rep
	// can't be reached in time. Missing file (or not on home): it checks money only.
	let rates = {};
	let ratesTime = 0;
	let incomeModel = null;
	let push = null;
	let pushTime = 0;
	try {
		const plan = JSON.parse(ns.read(AUG_PLAN_FILE));
		rates = plan.perSecond ?? {};
		ratesTime = plan.time ?? 0;
		incomeModel = plan.incomeModel ?? null; // income curve, for the money budget
		push = plan.daedalusPush ?? null;      // Daedalus invite only lacks installed augments
		pushTime = plan.checkedAt ?? 0;
	} catch {
		// no plan yet
	}
	const arg = JSON.stringify({ factions: order, rates, ratesTime, incomeModel, push, pushTime });
	const result = await runHelper(ns, CONFIG.goalsHelper, CONFIG.goalsImports, GOALS_PORT, arg);
	return result?.goals ? result : null;
}

/** Runs singularity/workers/city-plan.js and returns the plan, or null if it couldn't run. */
async function refreshPlan(ns, cities) {
	const arg = JSON.stringify({ groups: cities.groups, otherSources: cities.otherSources });
	const result = await runHelper(ns, CONFIG.planHelper, CONFIG.planImports, PLAN_PORT, arg);
	return result?.groups ? toPlan(result.groups) : null;
}

/** The city plan with a lookup of what each faction in a group still sells that's wanted. */
function toPlan(groups) {
	return { groups, needs: (group, faction) => group.needs[faction] ?? [] };
}

/** Starts a helper, waits for it, and returns the JSON it posted on its port (only if posted after asking). */
async function runHelper(ns, script, imports, port, ...args) {
	const askedAt = Date.now();
	const pid = startHelper(ns, script, imports, ...args);
	if (pid === 0) return null;
	while (ns.isRunning(pid)) await ns.sleep(100);
	try {
		const result = JSON.parse(ns.peek(port));
		return result.time >= askedAt ? result : null;
	} catch {
		return null;
	}
}
