// Design: docs/bladeburner.md
// @ts-check
/**
 * One-shot for bladeburner/node-eta.js: reads the augmentation facts that cannot change within a run (every faction's
 * augmentations, their stats, rep requirements and "no queued augs" prices, NeuroFlux and The Red Pill, favor, and the invite
 * requirements) and writes them to data/node-eta-catalog.json, keyed by the run's last augmentation install. It exists because
 * Singularity calls cost 16x their RAM at Source-File 4 level 1 (4x at level 2) outside BitNode 4: reading all this inside
 * node-eta.js made that script over 400GB at SF4.1. Here the cost is paid for a moment, once per run, on whichever server has room.
 * Gets one JSON argument from node-eta.js: { stamp, installed, queued, augStep, factions }.
 *   run /bladeburner/workers/aug-catalog.js '{"stamp":"0","installed":[],"queued":0,"augStep":1.9,"factions":["CyberSec"]}'
 */
export const CATALOG_FILE = "data/node-eta-catalog.json";
const COMBAT_STATS = ["strength", "defense", "dexterity", "agility"];
const RED_PILL = "The Red Pill";
const NEURO_FLUX = "NeuroFlux Governor";

/** @param {NS} ns */
export async function main(ns) {
	const given = JSON.parse(String(ns.args[0] ?? "{}"));
	const sing = ns.singularity;
	const installed = new Set(given.installed ?? []);
	const queuedFactor = (given.augStep || 1.9) ** (given.queued || 0);
	/** @type {Map<string, any>} */
	const pool = new Map();
	/** @type {Record<string, number>} */
	const favor = {};
	/** @type {Record<string, any>} */
	const gateRequirements = {};
	for (const faction of given.factions ?? []) {
		let list = [];
		try { list = sing.getAugmentationsFromFaction(faction); } catch { continue; }
		try { favor[faction] = sing.getFactionFavor(faction); } catch { /* unknown faction: no favor */ }
		try { gateRequirements[faction] = sing.getFactionInviteRequirements(faction); } catch { /* no gate: assumed open */ }
		for (const name of list) {
			if (installed.has(name) || name === NEURO_FLUX || name === RED_PILL) continue;
			const stats = sing.getAugmentationStats(name);
			const hackMult = stats.hacking ?? 1;
			const hackExp = stats.hacking_exp ?? 1;
			const combat = COMBAT_STATS.map((key) => stats[key] ?? 1);
			if (hackMult <= 1 && hackExp <= 1 && combat.every((value) => value <= 1)) continue;
			const rep = sing.getAugmentationRepReq(name);
			const seen = pool.get(name);
			if (seen) { seen.rep = Math.min(seen.rep, rep); seen.f.push(faction); continue; }
			pool.set(name, { name, price: sing.getAugmentationPrice(name) / queuedFactor, rep, f: [faction], h: hackMult, e: hackExp, cs: combat });
		}
	}
	let neuroFlux = null;
	try {
		const stats = sing.getAugmentationStats(NEURO_FLUX);
		neuroFlux = {
			price: sing.getAugmentationPrice(NEURO_FLUX) / queuedFactor, rep: sing.getAugmentationRepReq(NEURO_FLUX),
			h: stats.hacking ?? 1, e: stats.hacking_exp ?? 1, cs: COMBAT_STATS.map((key) => stats[key] ?? 1),
		};
	} catch { /* not offered */ }
	const redPill = { rep: sing.getAugmentationRepReq(RED_PILL), price: sing.getAugmentationPrice(RED_PILL) / queuedFactor };
	const catalog = { stamp: given.stamp, pool: [...pool.values()], neuroFlux, favor, gateRequirements, redPill };
	ns.write(CATALOG_FILE, JSON.stringify(catalog), "w");
	if (ns.getHostname() !== "home") ns.scp(CATALOG_FILE, "home");
}
