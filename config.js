// Design: docs/config.md
// @ts-check
/**
 * Choices that depend on where you are in the game: which augments are worth buying, which
 * factions to work for, when to reset, how freely to spend, where to go after this BitNode.
 * The defaults suit a hacking run (for example BitNode 4 with no gang yet). Plain data, 0GB.
 *
 * Change them without editing this file: create data/config.json in the game
 * (`nano data/config.json`) with only what you want different. It lives in the game alone
 * (git and bitburner-filesync never touch it), so each player keeps their own. Objects are
 * merged key by key; lists and single values replace the default. For example:
 *
 *   {
 *     "augments": { "wantStats": ["hacking", "rep", "hacknet", "darknet", "combat", "crime"] },
 *     "bitnodeRoute": [{ "bitNode": 4, "level": 3 }, { "bitNode": 5, "level": 1 }]
 *   }
 *
 * "profile" picks one of PRESETS below first; data/config.json is applied on top of it.
 * Scripts read the settings when they start, so restart a script after changing them.
 * utils/config.js does the loading; `run /tools/show-config.js` prints the result.
 */

// Augment stats in groups, for augments.wantStats. The labels show up in `augs` (buy-augs --dry).
// A stat counts when the augment raises it (multiplier above 1), or lowers it for LOWER_IS_BETTER.
export const STAT_GROUPS = {
	"hacking": {
		hacking: "hack", hacking_exp: "hack exp", hacking_chance: "hack chance", hacking_speed: "hack speed",
		hacking_money: "hack money", hacking_grow: "grow",
	},
	"rep": { faction_rep: "faction rep", company_rep: "company rep" },
	"hacknet": {
		hacknet_node_money: "hacknet money", hacknet_node_purchase_cost: "hacknet node cost",
		hacknet_node_ram_cost: "hacknet RAM cost", hacknet_node_core_cost: "hacknet core cost",
		hacknet_node_level_cost: "hacknet level cost",
	},
	"darknet": { dnet_money: "darknet money" },
	"combat": {
		strength: "str", strength_exp: "str exp", defense: "def", defense_exp: "def exp",
		dexterity: "dex", dexterity_exp: "dex exp", agility: "agi", agility_exp: "agi exp",
	},
	"charisma": { charisma: "cha", charisma_exp: "cha exp" },
	"work": { work_money: "work money" },
	"crime": { crime_money: "crime money", crime_success: "crime success" },
	"bladeburner": {
		bladeburner_max_stamina: "bb max stamina", bladeburner_stamina_gain: "bb stamina gain",
		bladeburner_analysis: "bb analysis", bladeburner_success_chance: "bb success",
	},
};
export const LOWER_IS_BETTER = [
	"hacknet_node_purchase_cost", "hacknet_node_ram_cost", "hacknet_node_core_cost", "hacknet_node_level_cost",
];

export const DEFAULTS = {
	profile: "hacking",

	augments: {
		// Stat groups (STAT_GROUPS above) that make an augment worth buying. Used by buy-augs.js,
		// and through it by player-work.js (rep goals via singularity/workers/faction-goals.js, cities via singularity/workers/city-plan.js).
		wantStats: ["hacking", "rep", "hacknet", "darknet"],
		// Always worth buying, whatever they boost, with the reason shown in `augs`.
		special: {
			"The Red Pill": "lets you destroy the BitNode",
			"Neuroreceptor Management Implant": "no penalty for unfocused work",
			"CashRoot Starter Kit": "$1m and BruteSSH.exe after every reset",
		},
		// Never worth buying, even if they boost a wanted stat.
		never: [],
		// Money stats count by where this run's money comes from (docs/aug-reset.md, "Income mix"). Each stat listed
		// under a source below has its resetRule weight multiplied by that source's portion of the money earned
		// (game's getMoneySources, posted by buy-augs.js on port 38), and stops being worth buying below minPortion.
		// Keys are getMoneySources names. A gang, stocks and the rest raise no augment stat (gang members don't
		// use your augments), so the more they earn, the less every money augment counts. Stats not listed
		// (hacking level, exp, speed, rep, combat) keep their full weight: they help whatever pays.
		incomeMix: {
			enabled: true,
			stats: {
				"hacking": ["hacking_money", "hacking_grow"],
				"hacknet": ["hacknet_node_money", "hacknet_node_purchase_cost", "hacknet_node_ram_cost", "hacknet_node_core_cost", "hacknet_node_level_cost"],
				"darknet": ["dnet_money"],
				"crime": ["crime_money", "crime_success"], // only if "crime" is in wantStats
				"work": ["work_money"],                    // only if "work" is in wantStats
			},
			minPortion: 0.05,          // a money stat whose sources earn less than 5% doesn't make an augment worth buying
			minEarned: 1e8,            // below this much earned this run, the whole BitNode's mix is used
			unknownPortions: { "hacking": 1 }, // before anything is posted: a hacking run
			maxAgeMinutes: 30,         // an older post counts as missing (auto-reset.js reposts every 10 minutes)
		},
		// Donations (singularity/donate-rep.js). Key augments (resetRule.keyAugs) always get theirs once a seller has the
		// favor. anyFaction: also buy the missing rep for other wanted augments at joined factions with that favor, but only
		// from cash beyond what this reset's planned purchases cost, times `safety` (augment prices rise 1.9x per purchase, less with SF11).
		// On by default; `donate-rep.js --dry` shows what it would do, anyFaction: false turns it off (docs/aug-reset.md).
		donations: { anyFaction: true, safety: 1.25 },
		// Spend what's left on NeuroFlux Governor after the rest (buy-augs --no-neuroflux turns it off once).
		neuroflux: true,
		// When to reset (buy-augs --dry / --plan, auto-reset.js, install-augs.js). The rule: reset at
		// the moment that gives the most augment value per hour of the run (docs/aug-reset.md).
		resetRule: {
			keyAugs: ["The Red Pill"], // reset as soon as one of these is ready
			// Value of an augment = sum of weight x ln(multiplier) over its wanted stats. For the money stats in
			// incomeMix.stats this is the weight when that source earns all the money; it is multiplied by the
			// source's real portion (so hacknet counts in full only when hacknet pays for everything).
			weights: {
				hacking: 1, hacking_money: 1, hacking_speed: 1, faction_rep: 1,
				hacking_exp: 0.5, hacking_chance: 0.5, hacking_grow: 0.5,
				company_rep: 0.25,
				hacknet_node_money: 1, dnet_money: 1,
				hacknet_node_purchase_cost: 0.5, hacknet_node_ram_cost: 0.5, hacknet_node_core_cost: 0.5, hacknet_node_level_cost: 0.5,
				crime_money: 1, crime_success: 0.5, work_money: 1,
			},
			defaultWeight: 0.2,   // stats not listed above (e.g. combat, if added to wantStats)
			// Favor counts as a rep multiplier at that faction, times this (it only speeds up the
			// rep-limited part of the next run).
			favorWeight: 0.5,
			// Value of augments without useful stats (The Red Pill is in keyAugs instead).
			specialValue: { "Neuroreceptor Management Implant": 0.25, "CashRoot Starter Kit": 0.05 },
			overheadMinutes: 5,   // fixed cost of one reset, added to the run age
			minRunMinutes: 30,    // never reset a run younger than this
			// null: off. A number holds the reset until that many augments (NeuroFlux levels count) are ready to
			// install, e.g. 40 once for the "It's time to install" achievement (40 queued at once). The key aug,
			// the Daedalus push and the end-game rule still reset first. Turn it back to null afterwards.
			holdForQueued: null,
			waitMargin: 0.05,     // wait only if a later moment beats now by more than 5% per hour
			horizonHours: 6,      // how far ahead the forecast looks
			// Only moments this close count as a better "later", so a forecast that keeps promising a
			// little more a bit further on can't postpone the reset for ever (null: the whole horizon).
			// 180, not 60: in the offline simulation a 60 min window and the 4h guarantee cut runs short
			// and cost 5-25% of the time to The Red Pill (docs/aug-reset.md).
			maxWaitMinutes: 180,
			// Guarantee: a run this old resets once the batch is worth at least x guaranteeSpeed,
			// whatever the forecast says (null turns it off).
			maxRunHours: null,
			guaranteeSpeed: 1.5,
			daedalusFavor: true,  // Daedalus rule: reset for 150 favor (donations) when that beats working for The Red Pill
			// Daedalus push: once the invite only lacks installed augments (hack level and money met), buy the
			// cheapest augments, useful or not, and reset as soon as they cover the count. NeuroFlux levels
			// count as one augment, so leftover cash on NeuroFlux doesn't help. daedalusPushSpare: extra ones
			// in case a purchase fails (prerequisites).
			daedalusPush: true,
			daedalusPushSpare: 2,
			// After The Red Pill is installed, reset only if the batch gets hacking to w0r1d_d43m0n's level
			// sooner than keeping on. rebuildFactor: a new run's exp rate as a share of today's (it starts slower).
			afterRedPill: { rebuildFactor: 0.5 },
			// On the Bladeburner route, hold a reset while it would delay the next Black Op (the combat stats it wipes
			// would have to be rebuilt first); worked out from the live rank rate, chance and stats. false turns it off.
			blackOpHold: true,
			// Income curve (utils/income-curve.js): forecast cash with income that keeps growing
			// the way it has this run, instead of flat. Also used by faction-goals' money budget.
			incomeCurve: {
				enabled: true,
				sampleMinutes: 5,      // one income sample per this many minutes of run
				fitHours: 2,           // fit growth on this much recent history
				minSamples: 3,         // samples needed before this run's own fit is used
				minSpanMinutes: 20,    // ...spread over at least this long
				dampHours: 1.5,        // growth halves every this many hours ahead
				maxGrowthPerHour: 1.4, // ln per hour (about 4x/h): ignore anything steeper
				maxMult: 4,            // forecast income never above this many times today's
			},
			minRateGapMs: 120_000, // rep rates need two snapshots at least 2 minutes apart
			maxRateGapMs: 3 * 3600_000,
		},
	},

	// Focus for the player's work (player-work.js): "auto" = focused until the Neuroreceptor
	// Management Implant is installed, then unfocused; true = always focused; false = never.
	// The --focus / --no-focus flags win over this.
	playerFocus: "auto",

	// Studying (player-work.js). Below hackLevel, the player studies and nothing else takes over.
	studying: {
		// The free course crawls past ~level 45 and blocks crime (cash for home RAM, combat stats); the batcher and
		// XP farm keep adding levels afterwards.
		hackLevel: 50,
		city: "Sector-12",
		university: "Rothman University",
		course: "Computer Science", // the free course
		// Once cash covers paidSeconds of its fee (paidPerSecond, Rothman's price), switch to this much faster
		// course (several times the exp of the free one). "" = always the free course.
		paidCourse: "Algorithms",
		paidPerSecond: 960,
		paidSeconds: 600,
		// Past hackLevel with no faction or company work to do (waiting for an invite or a job), stop the free class and
		// commit the best-paying crime until that work opens up. false = keep the class running.
		idleCrime: true,
	},

	// Combat training (player-work.js trainStep; docs/combat-training.md): whenever a combat stat must reach a level (Bladeburner,
	// a gang or crime-faction invite, The Covenant), use whichever is fastest right now: the gym for the lowest stat, a crime that
	// trains several of the short stats at once, or Bladeburner's Training (members only; beside the work with The Blade's
	// Simulacrum). Compared from the game's formulas, your exp multipliers, the crime chances and the gym your cash allows.
	// false = the gym only, as before.
	combatTraining: { enabled: true },

	// Start stage only (player-work-start.js): create a port opener yourself when your hacking level allows it
	// and it would take no more than maxMinutes (the darkweb price needs cash the batcher hasn't made yet).
	createPrograms: { maxMinutes: 30 },

	// Factions player-work.js works for, in order. Each one's rep goal comes from the augments
	// still worth buying there. An augment sold by several counts for the first joined one.
	factionWork: {
		order: [
			"Daedalus",            // The Red Pill: needed to finish the BitNode
			"CyberSec",
			"Netburners",
			"Tian Di Hui",         // Neuroreceptor Management Implant (no unfocused penalty)
			"NiteSec",
			"The Black Hand",
			"BitRunners",
			// Megacorps: invites need company rep from a job there (companyWork below).
			"Bachman & Associates",
			"Clarke Incorporated",
			"Blade Industries",
			"OmniTek Incorporated",
			"NWO",
			"ECorp",
			"Fulcrum Secret Technologies",
			// City factions last, and only once joined (player-work.js decides which, see `cities`).
			"Sector-12", "Aevum", "Chongqing", "New Tokyo", "Ishima", "Volhaven",
			// Any other joined faction that offers work (a crime faction, Silhouette, The Covenant, Illuminati, the other
			// megacorps) comes after these, in the order joined: worked for once joined, never waited for.
		],
		// "auto": the kind of work the faction offers that earns the most rep from the player's skills (utils/faction-work.js;
		// some factions offer no hacking work, and field work wins once combat skills and charisma are high).
		// "hacking", "field" or "security": that kind wherever the faction offers it, else the best one it does offer.
		workType: "auto",
	},

	// Megacorp jobs (player-work.js, when no faction needs rep) that lead to faction invites, in order.
	companyWork: {
		companies: [
			{ company: "Bachman & Associates", faction: "Bachman & Associates" },
			{ company: "Clarke Incorporated", faction: "Clarke Incorporated" },
			{ company: "Blade Industries", faction: "Blade Industries" },
			{ company: "OmniTek Incorporated", faction: "OmniTek Incorporated" },
			{ company: "NWO", faction: "NWO" },
			{ company: "ECorp", faction: "ECorp" },
			{ company: "Fulcrum Technologies", faction: "Fulcrum Secret Technologies" },
		],
		field: "Software", // promotions here depend on hacking (and charisma)
		repNeeded: 400_000,
	},

	// Crime factions (player-work.js, Bladeburner route only): they sell most of the combat augments, and their invites need
	// karma and kills (crimes), a city (a flight) and combat levels (the gym). singularity/workers/crime-invites.js picks the
	// first one in this order that sells a wanted augment and whose other needs (hacking level, no CIA/NSA job) are met;
	// player-work.js does the crimes before faction work, flies there once only the city is left, and trains in the gaps.
	// Easiest invites first. enabled: false = never chase these invites. crimes: null = every crime (Homicide wins), or a list.
	crimeFactions: {
		enabled: true,
		factions: ["Slum Snakes", "Tetrads", "The Syndicate", "Speakers for the Dead", "The Dark Army"],
		crimes: null,
	},

	// Route focus (docs/route-focus.md): on the hacking route, player-work.js works out what the way out waits for (Daedalus' invite
	// needing hacking level, The Red Pill's rep, w0r1d_d43m0n's level) and posts it on port 44. While hacking exp is what the route
	// waits for, the XP farm keeps the spare RAM (share-manager yields), faction work goes to the faction whose augments are worth
	// the most per missing rep, and while any step is clear the gang invite's crimes and gym and the sleeves' combat training wait.
	// enabled: false = every script behaves as it did before.
	routeFocus: { enabled: true },

	// City factions (player-work.js): rival groups, tried in this order, one group per run.
	// A group is only joined if one of its factions sells a wanted augment that no faction in
	// otherSources sells (those are joined anyway).
	cities: {
		groups: [
			["Sector-12", "Aevum"],
			["Chongqing", "New Tokyo", "Ishima"],
			["Volhaven"],
		],
		otherSources: ["CyberSec", "Tian Di Hui", "NiteSec", "The Black Hand", "BitRunners", "Netburners", "Daedalus"],
	},

	// Spending stages for hacknet-manager.js, pserv-manager.js, stock-trader.js and the home
	// upgrades (singularity/upgrade-home-ram.js, upgrade-home-cores.js). A stage
	// applies once script income reaches minIncome ($/s) and never loosens until restart.
	//   reserve           - cash the manager never touches
	//   maxFraction       - largest share of current cash spent in one pass (hacknet, stocks)
	//                       or on one purchase (servers)
	//   maxPaybackSeconds - hacknet only: buy if cost / extra $ per second is below this; 0 = off.
	//                       Short by default, since home RAM, servers and augs pay off better
	//                       in most BitNodes. Raise it where hacknet is strong.
	//   minShareOfIncome  - hacknet only: stop once hacknet makes less than this share of income; 0 = off
	hacknetBuying: [
		{ name: "early", minIncome: 0, reserve: 1e6, maxFraction: 0.50, maxPaybackSeconds: 30 * 60, minShareOfIncome: 0 },
		{ name: "growing", minIncome: 1e5, reserve: 30e6, maxFraction: 0.25, maxPaybackSeconds: 15 * 60, minShareOfIncome: 0.01 },
		{ name: "established", minIncome: 1e7, reserve: 300e6, maxFraction: 0.10, maxPaybackSeconds: 5 * 60, minShareOfIncome: 0.01 },
		{ name: "late", minIncome: 1e8, reserve: 1e9, maxFraction: 0.02, maxPaybackSeconds: 0, minShareOfIncome: 0.01 },
	],
	// Hacknet Servers (BitNode 9, or Source-File 9): hacknet/hash-manager.js, see docs/hacknet.md. It uses hacknetBuying's
	// reserve and maxFraction for cash (under the reserve, only buys that pay back before income would refill it); its payback
	// limit comes from the run instead of maxPaybackSeconds.
	//   enabled           - kill switch: false leaves hacknet servers and hashes alone
	//   paybackShare      - buy growth that pays back within this share of the time left in the run (servers are lost at the
	//                       next install): 0.5 means it at least doubles its cost before then
	//   minHorizonMinutes - the shortest "time left in the run" it assumes (a fresh run, or one past its usual length)
	//   lendRam           - "auto": scripts may use a hacknet server's RAM only when they earn more per GB than its hashes;
	//                       true: always; false: never
	//   weights           - how much each use of hashes counts against selling them (1 = at the value worked out, 0 = never):
	//                       money, corpFunds, contracts, maxMoney, bladeburnerRank, study, gym
	hacknetHashes: {
		enabled: true, paybackShare: 0.5, minHorizonMinutes: 60, lendRam: "auto",
		weights: { money: 1, corpFunds: 1, contracts: 1, maxMoney: 1, bladeburnerRank: 1, study: 1, gym: 1 },
	},
	serverBuying: [
		{ name: "early", minIncome: 0, reserve: 1e6, maxFraction: 0.75 },
		{ name: "growing", minIncome: 1e5, reserve: 30e6, maxFraction: 0.50 },
		{ name: "established", minIncome: 1e7, reserve: 300e6, maxFraction: 0.40 },
		{ name: "late", minIncome: 1e8, reserve: 1e9, maxFraction: 0.25 },
	],
	stockTrading: [
		{ name: "early", minIncome: 0, reserve: 5e6, maxFraction: 0.9 },
		{ name: "growing", minIncome: 1e5, reserve: 50e6, maxFraction: 0.9 },
		{ name: "established", minIncome: 1e7, reserve: 500e6, maxFraction: 0.9 },
		{ name: "late", minIncome: 1e8, reserve: 2e9, maxFraction: 0.9 },
	],
	// stocks/stock-trader.js decisions, all on; set one to false to turn it off (see docs/stocks.md):
	//   costAware         - buy only when the expected drift over the time the forecast lasts pays for the spread and commissions
	//   cycleClock        - with 4S, find the market's cycle boundaries (every TicksPerCycle ticks) and use the time left in the cycle
	//   rotate            - with 4S and no cash left, sell the weakest holding to fund a clearly better stock
	//   holdBackForBuyers - keep the cash a home RAM/cores, programs or donation buyer is about to need (its note on port 33)
	//                       instead of spending it on shares, when income covers the gap within one market cycle
	stocks: { costAware: true, cycleClock: true, rotate: true, holdBackForBuyers: true },
	// Home RAM and core upgrades (singularity/upgrade-home-ram.js, upgrade-home-cores.js): buy while the
	// cash left afterwards still covers reserveSeconds of income, so the batcher, servers and augments
	// aren't starved. RAM is the best early buy (every other manager runs on it) and keeps 2 minutes;
	// cores only speed up grow/weaken on home and pay back slower, so they keep 5. Until there is an
	// income reading (the start of a run) at most fallbackFraction of the cash is spent per upgrade.
	// ram.maxGB and cores.max cap home for the whole BitNode (null = no cap); even the buy before an install
	// stops there. A challenge (CHALLENGES below) sets them.
	homeUpgrades: {
		ram: { reserveSeconds: 120, fallbackFraction: 0.5, maxGB: null },
		cores: { reserveSeconds: 300, fallbackFraction: 0.25, max: null },
	},

	// What an augmentation install keeps and what it wipes (docs/install-persistence.md). Gangs, Bladeburner, favor, home
	// RAM/cores, stock market access and sleeves stay; money, faction rep, skills, servers, hacknet, Go bonuses and Stanek
	// charge go. routeRepResets: node-eta.js's route model restarts faction rep at every install and lets favor carry
	// (false = the old model, which kept rep across installs and so made the hacking route look shorter). spendLeftover:
	// before installing, install-augs.js spends the cash left after the home upgrades on what the install keeps: the stock
	// market access the trader buys anyway, then gang equipment (false = home upgrades only, the rest of the cash is lost).
	persistence: { routeRepResets: true, spendLeftover: true },

	// startup.js: home RAM (GB) at which "auto" picks each stage, and scripts it never starts
	// (paths as in its list, e.g. "darknet/dnet-manager.js").
	startupStages: { start: 0, early: 64, mid: 128, late: 256 },
	startupSkip: [],

	// singularity/buy-programs.js. DarkscapeNavigator.exe ($50m, opens the darknet) is normally bought after the
	// last port opener (SQLInject, $250m). Once home has darknetFirstHomeRam GB it is bought before that opener,
	// so the darknet's income starts sooner. null = startupStages.mid, the size where startup.js starts the darknet
	// manager; a huge number (1e9) keeps the old order.
	programs: { darknetFirstHomeRam: null },

	// How often darknet/dnet-manager.js reports. The script log gets the full status line every logMinutes; the
	// terminal gets a short one every terminalMinutes (0 = never), or at once when a stasis link fails.
	darknetLog: { logMinutes: 5, terminalMinutes: 30 },

	// darknet/dnet-manager.js. storm.enabled: a STORM_SEED.exe found on an opened server is unleashed once the darknet has
	// run dry (no new servers for a long time, income well under this run's own best, nothing left to crack; the rule and
	// its ratios are in darknet/storm-rule.js and darknet/config.js). A storm deletes most servers that are not stasis-linked
	// and restarts the rest. false = never unleash; the status line still says what it would do.
	darknet: { storm: { enabled: true } },

	// tools/api-advice.js and the managers that exit without their API: when a script runs without something a BitNode or Source-File
	// unlocks (Singularity, BitNode multipliers, Gang, Bladeburner, Formulas.exe), print once per BitNode run what is missing,
	// what the scripts do meanwhile and what to do about it (which BitNode to destroy, what to buy), and show it in `status`.
	// Design: docs/api-advice.md. enabled: false = say nothing.
	missingApiAdvice: { enabled: true },

	// Mechanics a BitNode makes worthless (startup.js; needs the BitNode multipliers, so BitNode 5 or Source-File 5; without
	// them nothing is held back). A script is not started while a multiplier listed for it is below minMultiplier.
	// `force` lists scripts to start anyway (paths as in startupSkip), and enabled: false turns the whole check off,
	// for example to chase an achievement that needs the mechanic. `gates` maps a script to the multipliers it lives on.
	mechanicGates: {
		enabled: true,
		minMultiplier: 0.1,
		force: [],
		gates: {
			"hacknet/hacknet-manager.js": ["HacknetNodeMoney"],
			"hacknet/hash-manager.js": ["HacknetNodeMoney"],
			"gang/gang-manager.js": ["GangSoftcap"],
		},
	},

	// Hacking worth (startup.js, hack/ready.js; needs the BitNode multipliers, so BitNode 5 or Source-File 5): hackWorth() works
	// out the money per GB of RAM a batcher makes here against a BitNode with every multiplier at 1 (server max money, hack
	// money, growth and weaken rates). Below minWorth, hacking earns too little for its RAM, so the batcher is not started and
	// share and the XP farm get the RAM. At 0.02 that is BitNodes 3, 8, 9 and 11 (and 12 from about level 65); 2 (about 7%)
	// and 4 (about 9%) still hack. enabled: false, or "hack/batcher.js" in mechanicGates.force, hacks anyway.
	hackWorth: { enabled: true, minWorth: 0.02 },

	// Gang (gang/gang-manager.js; BitNode 2, or anywhere with Source-File 2). Design and maths: docs/gang.md.
	gang: {
		// Factions to create the gang with, in order: the first one you're a member of is used, and
		// that decides the gang type for good. Slum Snakes and the others here make a COMBAT gang
		// (best money, Human Trafficking, and the strongest territory power); the invite needs combat
		// 30, karma -9 and $1m, which player-work.js gets in BitNode 2 (gang.factions[0]): Homicide for
		// the karma, then the gym for the stats.
		// For a HACKING gang use ["NiteSec", "The Black Hand"]: no crimes needed (your hacking already
		// gets the NiteSec invite), but less money and weaker in territory clashes.
		factions: ["Slum Snakes", "Tetrads", "The Syndicate", "Speakers for the Dead", "The Dark Army"],
		// Crimes player-work.js may commit for the gang (invite needs, and karma -54,000 outside BitNode 2):
		// the one with the most expected karma per minute at your success chance (a failure still gives a
		// quarter), re-picked every 2 minutes. That is Homicide at any chance. null = every crime in the game,
		// or a list of names, e.g. ["Mug", "Homicide"].
		inviteCrimes: null,
		startInvite: true,          // below a 64GB home (start stage) work on the invite too, so the gang starts early; false = wait for player-work.js
		inviteGym: true,            // once karma is met, missing combat stats go to the gym (much faster); false = crimes
		// Growth (on by default): each member earns or trains, whichever is worth more over the horizon, and ascends when
		// the stronger multiplier outweighs the re-training. The horizon is the run's age (so an older run invests for
		// longer), within the limits below. enabled: false = the old rules: train below trainLevel, ascend at ascendAt.
		growth: {
			enabled: true,
			horizonMinSeconds: 3600,  // never value growth over less than this
			horizonMaxSeconds: 86_400, // ...or more than this
			recoverySeconds: 300,     // training time that rebuilds a member's stats after an ascension
			cycleSeconds: 1500,       // a member ascends after about this much training (15 to 60 minutes is best in simulation; 2 minutes stalls)
			probeMaxSeconds: 7200,    // longest training stretch the model looks ahead
			minEarnShare: 1 / 3,      // at least this share of the members always earns (cash flow for gear, respect to recruit), however good training looks
		},
		trainLevel: 200,            // growth off only: members train until their main stat (combat average, or hacking) reaches this
		trainTasks: { combat: "Train Combat", hacking: "Train Hacking" },
		focus: "auto",              // "respect", "money", or "auto": respect until the gang is full (12), then money
		ascendAt: 1.5,              // growth off only: ascend once the main-stat multiplier would grow this much
		ascendMaxRespectShare: 0.25, // growth off only: ...unless that member holds more than this share of the gang's respect
		maxWantedPenalty: 0.05,     // above this wanted penalty, weakest earners switch to a cool task...
		okWantedPenalty: 0.01,      // ...until it is back below this
		coolTasks: ["Vigilante Justice", "Ethical Hacking"],
		warfareTask: "Territory Warfare",
		warfareShare: 0.5,          // with a full gang and territory left: this share of trained members builds power
		engageAt: 0.55,             // clashes on once our share of the land that would change hands (win chance and gain, over every gang holding land) is this high
		disengageAt: 0.5,           // ...and off again below this
		buyAugmentations: true,     // gang member augments (permanent through ascension) first, then equipment
		planMs: 20_000,             // re-plan tasks and ascensions this often
		logMs: 300_000,             // append a metric sample to data/gang-log.json this often (0 = never)
		buyMs: 60_000,              // equipment pass this often
		// Spending stages for equipment, as for hacknetBuying (reserve, maxFraction of cash per pass).
		buying: [
			{ name: "early", minIncome: 0, reserve: 5e6, maxFraction: 0.10 },
			{ name: "growing", minIncome: 1e5, reserve: 50e6, maxFraction: 0.10 },
			{ name: "established", minIncome: 1e7, reserve: 500e6, maxFraction: 0.10 },
			{ name: "late", minIncome: 1e8, reserve: 2e9, maxFraction: 0.05 },
		],
	},

	// Grafting (singularity/player-work.js step 2c and the idle gap, singularity/graft-plan.js; BitNode 10, or anywhere with
	// Source-File 10). Design: docs/grafting.md. enabled: false = never grafts.
	//   maxFraction: a graft may cost at most this share of the cash; and only cash beyond the reset's planned purchases
	//                (data/aug-plan.json cost) times `safety` counts, since the planned buys are cheaper per augment.
	//   minValue:    the least the reset rule's value of an augment (augValue, ln of its multipliers) must be, after Entropy.
	//   entropy:     true = each graft's Entropy stack (every multiplier x0.98 for the rest of the BitNode, kept across installs;
	//                the Congruity Implant clears it) is subtracted from the augment's value (utils/aug-filter.js entropyStackCost); false = ignored.
	// While the player has other work only augments no joined faction sells are grafted; with nothing else to do, any.
	grafting: { enabled: true, maxFraction: 0.5, safety: 1.25, minValue: 0.05, entropy: true },

	// Corporation (corp/; BitNode 3, or anywhere with Source-File 3). Design: docs/corporation.md. enabled: false = never started.
	// The manager follows the in-game guide (Documentation -> Advanced Mechanics -> Corporation): a material division, then a
	// support division that feeds it, then a product division fed by both, all six cities each, the four investment rounds,
	// then public with no new shares and dividends. corp/plan.js decides each pass from the game's state and formulas.
	//   name:          the corporation's name.  selfFund: outside BitNode 3 (no seed money) create one with the player's own cash
	//                  ($150b) once the cash is selfFundCash x that; false = only in BitNode 3.
	//   industries:    the division for each role (materials -> support -> product, and the cheap "dummy" divisions that raise
	//                  the valuation before going public). mainCity: where products are developed (the biggest office).
	//   rounds:        rounds 1 and 2 follow the guide: office size per role, Advert levels per role, the support division's
	//                  warehouse level, and the research points each division gathers (everyone on research) before its office
	//                  switches to production and the offer may be taken.
	//   offers:        take an offer once its growth over the last windowMinutes falls below minGrowthPerHour (relative), or
	//                  after maxHours in the round. acceptOffers: false = never take one (watch the offers only). ipo: go public
	//                  after the fourth round.
	//   boostShare:    the most of a warehouse boost materials may fill (less twice the room the division's own work used lately);
	//                  supportBoostShare: the share of round 2's money left that goes to the support division's boosts.
	//   reserveCycles: market cycles of expenses always kept (plus, during a research phase, the loss until its target).
	//   keepUpWithin:  a party when morale is more than this below its maximum; tea once energy is at least 2 (tea's flat gain,
	//                  capped at the maximum) or this far below it, whichever is more.
	//   interns:       an office of 9 or more puts a ninth of its staff on Intern (which holds energy and morale) when its tea
	//                  and parties would cost more than that ninth's share of the profit; false = always tea and parties.
	//   warehouseFull: from round 3 a warehouse gets a level once it is this full. officeStep: offices grow this many at a time;
	//                  supportOfficeRatio: the product division's other offices grow to this share of its main office.
	//   productInvestShare: design and marketing investment of a new product, each, as a share of the funds.
	//   dummyDivisions: before going public, buy cheap divisions while the valuation each adds is worth more than its price.
	//   budget:        from round 3, the share of the money left each pass that each part may spend (wilson: Wilson Analytics
	//                  whenever its price is within this share, advert: the product division's Advert, office: its main office,
	//                  upgrades: the corporation upgrades below (cheapest level first), productStorage: its warehouses and boosts,
	//                  supportOffices: its other offices, support: each material division's warehouses, boosts and offices,
	//                  dummy: dummy divisions, tribute: Shady Accounting and Government Partnership once public).
	//   researchOrder: the order research is bought in from round 3 (the guide's), each when it costs at most `pointShare` of
	//                  the division's research points; `with` buys more than one together (Market-TA.I is only worth it with II).
	//   price:         product prices before Market-TA.II: market price x a multiplier that goes up while stock sells out and
	//                  down while it piles up, steps of `step` growing to maxStep until both sides are known, then halving the
	//                  gap; never below minK.
	//   dividends:     once public, keep enough profit for tea and parties (from the game's energy and morale loss), the reserve
	//                  and the next purchase within waitMinutes, and pay out the rest (at most maxRate); a lower rate at once, a
	//                  higher one by at least minChange. weighOwnership: pay out only while a paid-out dollar brings the player
	//                  more (owned share, tribute: the game's dividend formula) than the same dollar kept adds to the market value
	//                  of their shares (usually 0% until the tribute is bought down); false = pay out whatever isn't needed.
	//   shareSales:    once public, post what the player's shares would raise (all but one, by the game's sale formula) for the
	//                  augment planner, which counts it as cash; auto-reset sells only what the batch it installs needs beyond
	//                  cash and stocks (the shares survive installs, and are worth nothing after the BitNode). false = never.
	//                  weighGrowth: count the stake at 1 / (1 + the valuation's growth per hour measured over growthWindowMinutes x
	//                  hours this BitNode has run), so shares are sold only for what beats the stake's own growth; false = proceeds.
	//   bribes:        spend `cashShare` of the money left each pass on the reputation the augmentation plan still needs (needs a
	//                  valuation of $100t and the Singularity API at 1x or 4x RAM to read faction reputation).
	corp: {
		enabled: true,
		name: "Corp",
		selfFund: true,
		selfFundCash: 2,
		industries: { materials: "Agriculture", support: "Chemical", product: "Tobacco", dummy: "Restaurant" },
		mainCity: "Sector-12",
		rounds: {
			1: { office: { materials: 4 }, advert: { materials: 2 }, rp: { materials: 55 } },
			2: { office: { materials: 8, support: 3 }, advert: { materials: 8 }, warehouse: { support: 2 }, rp: { materials: 700, support: 390 } },
		},
		offers: { windowMinutes: 10, minGrowthPerHour: 0.2, maxHours: 8 },
		acceptOffers: true,
		ipo: true,
		reserveCycles: 3,
		keepUpWithin: 0.5,
		interns: true,
		boostShare: 0.8,
		supportBoostShare: 0.5,
		warehouseFull: 0.7,
		officeStep: 15,
		supportOfficeRatio: 0.5,
		productInvestShare: 0.01,
		dummyDivisions: true,
		budget: { wilson: 1, advert: 0.2, office: 0.3, upgrades: 0.3, productStorage: 0.15, supportOffices: 0.1, support: 0.1, dummy: 0.5, tribute: 0.5 },
		upgrades: ["FocusWires", "Neural Accelerators", "Speech Processor Implants", "Nuoptimal Nootropic Injector Implants", "Smart Factories", "Smart Storage", "ABC SalesBots", "Project Insight"],
		researchOrder: [
			{ name: "Hi-Tech R&D Laboratory", pointShare: 0.5 },
			{ name: "Market-TA.I", with: ["Market-TA.II"], pointShare: 0.5, productsOnly: true },
			{ name: "Overclock", pointShare: 0.2 },
			{ name: "Sti.mu", pointShare: 0.2 },
			{ name: "Automatic Drug Administration", pointShare: 0.2 },
			{ name: "Go-Juice", pointShare: 0.2 },
			{ name: "CPH4 Injections", pointShare: 0.2 },
			{ name: "Drones", pointShare: 0.1 },
			{ name: "Drones - Assembly", pointShare: 0.1 },
			{ name: "Self-Correcting Assemblers", pointShare: 0.1 },
			{ name: "uPgrade: Fulcrum", pointShare: 0.1, productsOnly: true },
			{ name: "Drones - Transport", pointShare: 0.1 },
		],
		price: { step: 1.2, maxStep: 4, minK: 1 },
		dividends: { enabled: true, weighOwnership: true, waitMinutes: 10, maxRate: 0.9, minChange: 0.05 },
		shareSales: { enabled: true, weighGrowth: true, growthWindowMinutes: 120 },
		bribes: { enabled: true, cashShare: 0.5 },
	},

	// Sleeves (sleeves/; BitNode 10, or anywhere with Source-File 10). Design: docs/sleeves.md. enabled: false = never started.
	// The manager gives each sleeve one job every pass (sleeves/plan.js): shock recovery, then synchronization, then training
	// where a stat is missing, then the job the run needs most (the gang's karma, Bladeburner contracts, faction rep, company
	// rep), else the best crime for cash. It never touches the player (player-work.js owns that).
	//   priority:     "auto" gives sleeves to the most valuable jobs (sleeves/plan.js jobValues: the weights below, scaled by this
	//                 BitNode's multipliers, the route, the run's income and the crime stats) and drops jobs worth no more than cash
	//                 crime; "fixed" uses the order karma, Bladeburner, factions, companies with factionShare and companyShare as caps.
	//   weights:      a job's base value (karma is a gate, so the highest); decay: each further sleeve on the same job (karma,
	//                 Bladeburner contracts) is worth this much of the one before, so the jobs share the sleeves.
	//                 karmaHours: with a measured karma rate, no more sleeves grind karma than finish the gang's karma in this long.
	//   shock / sync: a sleeve recovers once its shock reaches `enter` (%) and until it is at or below `exit`; it synchronizes
	//                 once its sync is below `enter` and until it reaches `exit`. Work output is scaled by both.
	//   train:        combat / hacking: the level to train to, or "auto" (the level this run's jobs need: Bladeburner's combat floor,
	//                 the gang invite's combat stats, the study target); 0 = never train that stat. charisma: "auto" trains it
	//                 (Leadership, else Management, at the study university) while the player holds a company job, to the level
	//                 where a charisma point buys as much job rep per exp as a hacking point (charismaMax caps it).
	//   crimeLadder:  [crime, least average combat level] for the cash crime while the game's crime stats aren't known (they need
	//                 the Singularity API); with them the crime with the most money per second at the sleeve's success chance wins.
	//                 minCrimeChance: a cash crime must succeed this often.
	//   factionShare / companyShare: with priority "fixed", at most this share of the sleeves works for factions / companies.
	//   bladeburner.contracts: contracts the sleeves take on, in order, while the Bladeburner state is "run".
	//   buy:          sleeves (BitNode 10 only), memory upgrades (a higher memory lifts the sync a sleeve starts from) and sleeve
	//                 augmentations (kept through installs), each within the `buying` stage for the current income:
	//                 never below `reserve`, at most `maxFraction` of the cash per pass.
	//   sleeveFraction: a sleeve (Covenant, BitNode 10) may use this share of the cash above the stage's reserve instead of maxFraction:
	//                 it is permanent and costs $10t and up, far more than a tenth of the cash for most of a run.
	//   augments:     wantStats (STAT_GROUPS) and never: which sleeve augmentations are worth it, when stats can be read (Singularity
	//                 at 1x or 4x RAM); otherwise the cheapest first.
	//   manage:       false = the manager gives no sleeve a job (an idle sleeve gains no experience: the BN10 challenge needs that).
	//   hold:         BitNode 10 is the only place the Covenant sells sleeves (5, from $10t to $100q, kept for good), so while the next
	//                 one can be afforded within `runShare` x the time this run has taken (live price, cash and measured income; the
	//                 alternative is another whole BitNode 10 run), auto-destroy.js keeps the BitNode open, and once the cash has
	//                 reached `progress` of the price, auto-reset.js skips installs that would wipe it and the hacknet and server
	//                 managers leave it alone. When only combat skill (under 850) stands between the player and the Covenant's invite, the
	//                 shop also asks singularity/player-work.js to train it in the gym (the BitNode stays held for at most
	//                 runShare x the run's age of training). enabled: false = destroy as soon as the daemon allows and no Covenant
	//                 training. Design: docs/sleeves.md.
	sleeves: {
		enabled: true,
		manage: true,
		hold: { enabled: true, runShare: 1, progress: 0.5 },
		priority: "auto",
		sleeveFraction: 1,
		weights: { karma: 100, bladeburner: 50, faction: 20, company: 6, cash: 10, decay: 0.6, karmaHours: 2 },
		shock: { enter: 25, exit: 2 },
		sync: { enter: 90, exit: 100 },
		train: { combat: "auto", hacking: "auto", charisma: "auto", charismaMax: 500 },
		crimeLadder: [["Shoplift", 0], ["Mug", 20], ["Homicide", 50]],
		minCrimeChance: 0.5,
		factionShare: 0.5,
		companyShare: 0.25,
		bladeburner: { contracts: ["Tracking", "Bounty Hunter", "Retirement"] },
		buy: { sleeves: true, memory: true, augments: true },
		augments: { wantStats: ["hacking", "combat", "charisma", "crime", "work", "rep"], never: [] },
		buying: [
			{ name: "early", minIncome: 0, reserve: 5e6, maxFraction: 0.10 },
			{ name: "growing", minIncome: 1e5, reserve: 50e6, maxFraction: 0.10 },
			{ name: "established", minIncome: 1e7, reserve: 500e6, maxFraction: 0.10 },
			{ name: "late", minIncome: 1e8, reserve: 2e9, maxFraction: 0.05 },
		],
	},

	// Bladeburner (bladeburner/). route: "combat" plays Bladeburner (gym, then actions) and leaves the player to it;
	// "hacking" holds it so faction and company work get all the player's time. A route estimate posted on
	// port 36 (plan.route) wins over this. Black Ops done = the BitNode can end without w0r1d_d43m0n.
	// stanekFirst: with Source-File 7.3, joining the division installs The Blade's Simulacrum, which closes Stanek's Gift
	// for the rest of the BitNode; true makes bb-manage.js wait to join while the Gift is still open, until you accept it
	// or the first augmentation install closes it. Off here, on in BitNode 13 (see `bitnodes`), where the Gift is the point.
	// adaptiveSkills: skill points go where the live readings say they add the most rank per hour (success chance until it
	// is capped, Cyber's Edge or Overclock depending on how much of the time is spent resting, Reaper, Evasive System);
	// false = the fixed tiers (Overclock to 90 first). switchCity: play in the city whose population and chaos give the best
	// chances, when the gain beats the noise of the estimates; false = stay in the starting city. fieldAnalysis: while a safe
	// action is played, scout (Field Analysis) when a better one is too uncertain to call; false = only when nothing is safe.
	// blackOpSkills: the next Black Op's success chance steers the skill points too, once its rank is near (the late Black Ops
	// are far harder than any Contract or Operation, so chance skills must not stop mattering when those are capped); false =
	// only the Contracts and Operations count.
	// blackOpGate: attempt the next Black Op when its expected cost (time, rank lost, members killed and the hospital bill on a
	// failure) is below the rank it gives, or once it, not rank, holds the BitNode back and its chance has stopped growing fast
	// enough to be worth waiting for (bladeburner/team.js); always at 80 %. false = only at 80 %, as before.
	// hpGuard: a failed Contract, Operation or Black Op does damage, and damage that reaches the current HP sends the player to the
	// hospital (full HP again, for up to 10 % of the cash); the game repeats the running action without looking at HP. On: an
	// action whose worst-case failure would do that is priced (the failure chance times the hospital bill in seconds of income, or
	// the time to heal first in the Hyperbolic Regeneration Chamber, 2 HP a minute, whichever is cheaper) and the player heals
	// first when healing wins; an action that can't be priced or survived is not played (bladeburner/hp-guard.js). false = play
	// whatever the HP, as before.
	// team: recruit team members (free while every safe action's counts are used up, otherwise only when one saves the Black Op
	// more time than recruiting takes) and send the team size that gets the Black Op done cheapest; false = no recruiting and
	// the team assignment is left alone.
	bladeburner: {
		route: "combat", stanekFirst: false, adaptiveSkills: true, switchCity: true, fieldAnalysis: true, blackOpSkills: true,
		blackOpGate: true, team: true, hpGuard: true,
		// simulacrumFirst: on the Bladeburner route, buy The Blade's Simulacrum as soon as the Bladeburners faction has the rep
		// (1,250) and reset for it at once; once installed, player-work.js keeps working, training or committing crimes while
		// bb-pass.js plays (docs/bladeburner.md, "The Blade's Simulacrum"). false = never bought by the scripts.
		simulacrumFirst: true,
		// priorRoute: before Bladeburner has live readings, node-eta.js makes a first guess from the game's action formulas and
		// this BitNode's multipliers (rank gain, skill cost, combat levels); when hacking takes clearly less time (under 75 %),
		// it picks hacking at once and no gym time is spent measuring Bladeburner. false = always train and measure first.
		priorRoute: true,
		// priorHistory: while a run is young (no income or exp rate measured yet), node-eta.js starts from the last run's peak income
		// and exp rate (data/node-eta-history.json) so the hacking route can be simulated and the first guess has something to
		// compare Bladeburner with. false = wait for this run's own readings.
		priorHistory: true,
	},

	// tools/status.js. routeProgress: the BitNode block shows how far each way out is (hacking: Daedalus, The Red Pill,
	// w0r1d_d43m0n; Bladeburner: Black Ops done, rank, the next one's chance), the route node-eta.js picked in full and the other
	// on one line. false = only the hacking route's lines, as before Bladeburner existed.
	status: { routeProgress: true },

	// Go bot (go/go-bot.js, go/go-plan.js). rotation: the order it moves on to once the focus opponent's bonus
	// levels off. planAware: opponents in `boosts` jump the queue while the plan uses their bonus (Bladeburner running ->
	// combat stats, an open Daedalus rep goal -> rep gain; `gang` is empty because gang members never use your
	// multipliers, see docs/go-bot.md); false, or
	// `--no-plan` / `--rotation` on the bot, keeps the plain order. Opponent names: Netburners (hacknet),
	// Slum Snakes (crime success), The Black Hand (hacking money), Tetrads (combat stats), Daedalus (rep gain),
	// Illuminati (hack/grow/weaken speed).
	go: {
		planAware: true,
		rotation: ["The Black Hand", "Daedalus", "Illuminati", "Netburners", "Tetrads", "Slum Snakes"],
		boosts: {
			gang: [],
			bladeburner: ["Tetrads"],
			repGoals: ["Daedalus"],
		},
	},

	// XP farm (hack/xp-farm.js): weakens a cheap target with RAM the batcher leaves free, for hacking XP.
	// target: "auto" picks the rooted server with the most XP per thread-second whose weaken takes under maxWaveSeconds
	// (re-picked every wave), or name any rooted server you can hack (joesguns was the old fixed choice); headroom: share of
	// the network's RAM always left free for the batcher.
	xpFarm: { target: "auto", headroom: 0.15, maxWaveSeconds: 300 },

	// Where auto-destroy.js goes after w0r1d_d43m0n: the first entry whose Source-File level
	// isn't reached yet (counting the level this destroy gives). When all are done it waits for you.
	// Empty by default, since the route is each player's own plan: set it in data/config.json, e.g.
	//   "bitnodeRoute": [{ "bitNode": 4, "level": 3 }, { "bitNode": 2, "level": 1 }, { "bitNode": 5, "level": 1 }]
	bitnodeRoute: [],
	// On by default: when bitnodeRoute is empty or done, auto-destroy.js follows the suggestion by itself. Set false
	// (`autoroute off`) to only suggest the next BitNode (tools/status.js, the "ready" notice) and wait for you.
	// Your own bitnodeRoute is always followed first.
	// The suggestion walks bitnodePlan, the order docs/bitnode-order.md explains (every Source-File, from a new save to
	// BitNode 12): the first tier with a level you don't own yet. Within a tier the BitNode the game's multipliers make
	// easiest goes first (known with Source-File 5, otherwise the listed order). Replace the list to change the plan.
	bitnodeRouteAuto: true,
	bitnodePlan: [
		{ bitNode: 1, level: 1, tier: 1 },
		{ bitNode: 1, level: 2, tier: 2 }, // before BitNode 4, which is harsh with only Source-File 1
		{ bitNode: 4, level: 3, tier: 3 }, // Singularity RAM outside BitNode 4: 16x at level 1, 4x at 2, 1x at 3
		{ bitNode: 5, level: 1, tier: 4 }, // Intelligence only gains XP once you own Source-File 5
		{ bitNode: 1, level: 3, tier: 5 },
		{ bitNode: 2, level: 1, tier: 6 }, // gangs
		{ bitNode: 6, level: 1, tier: 7 }, // Bladeburner: its Black Ops end BitNodes 10, 9 and 13 without hacking
		{ bitNode: 10, level: 3, tier: 8 }, // sleeves; The Covenant sells more only inside BitNode 10 (each run is held open while the next one is worth the wait, sleeves.hold); `challenge bn10` on 10.1
		{ bitNode: 7, level: 3, tier: 9 }, // The Blade's Simulacrum free at level 3
		{ bitNode: 3, level: 3, tier: 10 }, // corporations; the full API free at level 3
		{ bitNode: 9, level: 3, tier: 11 }, // hacknet servers; a 128GB home start from level 2
		// Levels that only raise multipliers, in whichever order the multipliers make easiest.
		{ bitNode: 5, level: 3, tier: 12 },
		{ bitNode: 2, level: 3, tier: 12 },
		{ bitNode: 6, level: 3, tier: 12 },
		{ bitNode: 14, level: 3, tier: 13 }, // IPvGO
		{ bitNode: 15, level: 3, tier: 14 }, // darknet
		{ bitNode: 8, level: 3, tier: 15 }, // stock market
		{ bitNode: 13, level: 3, tier: 16 }, // Stanek's Gift
		{ bitNode: 11, level: 3, tier: 17 }, // cheaper augmentation batches, which help in BitNode 12
		// BitNode 12 has no top level. 50 is its challenge achievement; raise it to keep going.
		{ bitNode: 12, level: 50, tier: 18 },
	],

	// Per-BitNode overrides, keyed by BitNode number: laid over the settings above only while
	// in that BitNode (startup.js records which one). Same merge rules as data/config.json, which
	// (like a preset) can have its own `bitnodes` section. This is where BitNode tuning goes,
	// never `if (bitNode === N)` in a script. For example:
	//   "2": { augments: { wantStats: ["hacking", "rep", "combat", "crime"] } },
	bitnodes: {
		13: { bladeburner: { stanekFirst: true } }, // keep Stanek's Gift open (see `bladeburner` above)
	},

	// Challenge achievements to go for: names from CHALLENGES below, e.g. ["bn1"]. Set it with
	// `run /tools/set-config.js challenge bn1` (and `challenge clear` to stop).
	challenges: [],

	// Mechanics the scripts must not use: "bladeburner" (never join the division), "gang" (never form a gang), "corporation" (never
	// create one) and/or "sleeves" (no sleeve jobs or augmentations; owning sleeves is fine). Set by the challenges that need it
	// (CHALLENGES: bn2, bn3, bn6, bn7, bn10),
	// only in the BitNode they are about; empty = nothing is forbidden. The
	// capability helpers (utils/bladeburner.js, utils/gang.js, utils/corporation.js) then report the mechanic as not available, so its manager, ready
	// check, route estimate and player work stand down, and loadConfig (utils/config.js) drops what only that mechanic needs
	// (Bladeburner augments, the Bladeburner route, sleeve jobs for it, the gang's karma). A mechanic already joined is not undone.
	forbid: [],
};

// Challenge achievements ("BN1: Challenge" ...): each one is a set of overrides, laid over the preset (before
// data/config.json) while its name is in `challenges`. Its settings sit under `bitnodes`, so they only apply in
// the BitNode the challenge is about and can be switched on any time before it. See docs/challenges.md.
//   achievement - the game's name for it
//   rule        - what the game checks when the BitNode is destroyed
//   settings    - the overrides
//   nodes       - the BitNode(s) it is about (only for `retire`)
//   retire      - true: startup.js takes it out of `challenges` by itself once that BitNode has ended (the attempt is over,
//                 won or lost), so a later run of the same BitNode plays normally; set it again to retry. Used where leaving
//                 it on would keep blocking a mechanic the player wants in later runs.
export const CHALLENGES = {
	"bn1": {
		achievement: "BN1: Challenge",
		rule: "destroy BitNode 1 with at most 128GB of RAM and 1 core on home",
		settings: {
			bitnodes: {
				"1": {
					homeUpgrades: { ram: { maxGB: 128 }, cores: { max: 1 } },
					// Home never passes 128GB, so let the "late" scripts start there (they wait for room if home is full).
					startupStages: { late: 128 },
				},
			},
		},
	},
	// "Destroy the BitNode without joining the Bladeburner division" (BN6 and BN7): the game checks `Player.bladeburner === null` at the
	// destroy, and joining sticks until the BitNode ends, so one join anywhere in the run loses it. The way out is then the hacking route.
	"bn6": {
		achievement: "BN6: Challenge",
		rule: "destroy BitNode 6 without ever joining the Bladeburner division (the way out is w0r1d_d43m0n)",
		nodes: [6], retire: true,
		settings: { bitnodes: { "6": { forbid: ["bladeburner"] } } },
	},
	"bn7": {
		achievement: "BN7: Challenge",
		rule: "destroy BitNode 7 without ever joining the Bladeburner division (the way out is w0r1d_d43m0n)",
		nodes: [7], retire: true,
		settings: { bitnodes: { "7": { forbid: ["bladeburner"] } } },
	},
	// "Destroy BitNode 2 without forming a gang": the game checks `Player.gang === null` at the destroy.
	"bn2": {
		achievement: "BN2: Challenge",
		rule: "destroy BitNode 2 without ever forming a gang",
		nodes: [2], retire: true,
		settings: { bitnodes: { "2": { forbid: ["gang"] } } },
	},
	// "Destroy BitNode 3 without a corporation": the game checks `Player.corporation === null` at the destroy, and an install keeps one.
	"bn3": {
		achievement: "BN3: Challenge",
		rule: "destroy BitNode 3 without ever creating a corporation",
		nodes: [3], retire: true,
		settings: { bitnodes: { "3": { forbid: ["corporation"] } } },
	},
	"bn10": {
		achievement: "BN10: Challenge",
		rule: "destroy BitNode 10 with no sleeve holding an augmentation or any experience (owning idle sleeves is fine)",
		// `forbid: ["sleeves"]` means no jobs (work, training and crime give experience) and no sleeve augmentations (loadConfig turns it
		// into sleeves.manage: false and sleeves.buy.augments: false); buying sleeves and memory is allowed, so the Covenant hold
		// in BitNode 10 still works.
		nodes: [10], retire: true,
		settings: { bitnodes: { "10": { forbid: ["sleeves"] } } },
	},
};

// Names that stand for several challenges at once, for `challenge <name>` (tools/set-config.js): the BN6 and BN7 challenges are the
// same rule, so one command sets both and each retires by itself when its own BitNode ends.
export const CHALLENGE_GROUPS = {
	"bn6-7": ["bn6", "bn7"],
};

// Named sets of overrides, applied over DEFAULTS (and its `bitnodes` entry) before data/config.json. Pick one with
// "profile" in data/config.json. Add your own; only list what differs from DEFAULTS.
export const PRESETS = {
	"hacking": {},
	// Bladeburner as the way out of a BitNode: rank comes from Contracts/Operations, whose success
	// depends on combat stats, so combat and Bladeburner augments count and hacking ones don't
	// (they'd be lost at the next reset for nothing). Pick with "profile": "bladeburner".
	"bladeburner": {
		augments: {
			wantStats: ["rep", "hacknet", "darknet", "combat", "bladeburner"],
			resetRule: {
				weights: {
					strength: 1, defense: 1, dexterity: 1, agility: 1,
					strength_exp: 0.5, defense_exp: 0.5, dexterity_exp: 0.5, agility_exp: 0.5,
					bladeburner_success_chance: 1, bladeburner_max_stamina: 1, bladeburner_stamina_gain: 1, bladeburner_analysis: 1,
				},
			},
		},
	},
};
