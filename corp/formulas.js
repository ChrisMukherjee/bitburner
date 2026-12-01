// Design: docs/corporation.md
// @ts-check
/**
 * The game's corporation formulas and price tables (bitburner-src v3.0.0: Corporation/helpers.ts, Actions.ts, Division.ts,
 * data/CorporationUpgrades.ts, data/CorporationUnlocks.ts, ResearchMap.ts, data/BaseResearchTree.ts, and the in-game guide
 * "Corporation" under Documentation -> Advanced Mechanics), plus the boost-material optimizer. Pure, 0GB, no imports, so the
 * planner and the tests share one copy. A number here only changes when the game's does.
 */

/** Levelled corporation upgrades: price of the next level is base x mult^level; each level adds `benefit` to a 1x multiplier. */
export const UPGRADES = {
	"Smart Factories": { base: 2e9, mult: 1.06, benefit: 0.03 },
	"Smart Storage": { base: 2e9, mult: 1.06, benefit: 0.1 },
	"Wilson Analytics": { base: 4e9, mult: 2, benefit: 0.005 },
	"Nuoptimal Nootropic Injector Implants": { base: 1e9, mult: 1.06, benefit: 0.1 },
	"Speech Processor Implants": { base: 1e9, mult: 1.06, benefit: 0.1 },
	"Neural Accelerators": { base: 1e9, mult: 1.06, benefit: 0.1 },
	"FocusWires": { base: 1e9, mult: 1.06, benefit: 0.1 },
	"ABC SalesBots": { base: 1e9, mult: 1.07, benefit: 0.01 },
	"Project Insight": { base: 5e9, mult: 1.07, benefit: 0.05 },
};

/** One-time unlocks and their price in corporation funds. */
export const UNLOCKS = {
	"Export": 20e9,
	"Smart Supply": 25e9,
	"Market Research - Demand": 5e9,
	"Market Data - Competition": 5e9,
	"Shady Accounting": 500e12,
	"Government Partnership": 2e15,
	"Warehouse API": 50e9,
	"Office API": 50e9,
};

/** Research: its cost in research points and the research it needs first (null: the root). Product industries also have the uPgrade branch. */
export const RESEARCH = {
	"Hi-Tech R&D Laboratory": { cost: 5e3, after: null },
	"AutoBrew": { cost: 12e3, after: "Hi-Tech R&D Laboratory" },
	"AutoPartyManager": { cost: 15e3, after: "Hi-Tech R&D Laboratory" },
	"Automatic Drug Administration": { cost: 10e3, after: "Hi-Tech R&D Laboratory" },
	"Go-Juice": { cost: 25e3, after: "Automatic Drug Administration" },
	"CPH4 Injections": { cost: 25e3, after: "Automatic Drug Administration" },
	"Drones": { cost: 5e3, after: "Hi-Tech R&D Laboratory" },
	"Drones - Assembly": { cost: 25e3, after: "Drones" },
	"Drones - Transport": { cost: 30e3, after: "Drones" },
	"HRBuddy-Recruitment": { cost: 15e3, after: "Hi-Tech R&D Laboratory" },
	"HRBuddy-Training": { cost: 20e3, after: "HRBuddy-Recruitment" },
	"Market-TA.I": { cost: 20e3, after: "Hi-Tech R&D Laboratory" },
	"Market-TA.II": { cost: 50e3, after: "Market-TA.I" },
	"Overclock": { cost: 15e3, after: "Hi-Tech R&D Laboratory" },
	"Sti.mu": { cost: 30e3, after: "Overclock" },
	"Self-Correcting Assemblers": { cost: 25e3, after: "Hi-Tech R&D Laboratory" },
	"uPgrade: Fulcrum": { cost: 10e3, after: "Hi-Tech R&D Laboratory", productsOnly: true },
	"uPgrade: Capacity.I": { cost: 20e3, after: "uPgrade: Fulcrum", productsOnly: true },
	"uPgrade: Capacity.II": { cost: 30e3, after: "uPgrade: Capacity.I", productsOnly: true },
	"uPgrade: Dashboard": { cost: 5e3, after: "uPgrade: Fulcrum", productsOnly: true },
};

/** The four boost materials and the industry-data key of each one's factor. */
export const BOOSTS = { "Hardware": "hardwareFactor", "Robots": "robotFactor", "AI Cores": "aiCoreFactor", "Real Estate": "realEstateFactor" };
/** Storage space per unit of each boost material (MaterialInfo sizes), used when the game's material data has not been read. */
export const BOOST_SIZES = { "Hardware": 0.06, "Robots": 0.5, "AI Cores": 0.1, "Real Estate": 0.005 };

/** Price of `amount` levels of a levelled upgrade starting at `level` (calculateUpgradeCost). */
export function upgradeCost(name, level, amount = 1) {
	const upgrade = UPGRADES[name];
	if (!upgrade) return Infinity;
	return upgrade.base * upgrade.mult ** level * (1 - upgrade.mult ** amount) / (1 - upgrade.mult);
}

/** Price of growing an office from `size` by `increase` employees (calculateOfficeSizeUpgradeCost; officeInitialCost 4e9). */
export function officeUpgradeCost(size, increase, officeInitialCost = 4e9) {
	if (!(increase > 0)) return 0;
	return officeInitialCost / 0.09 * 1.09 ** (size / 3) * (1.09 ** (increase / 3) - 1);
}

/** Price of `amount` warehouse levels above `level` (upgradeWarehouseCost; warehouseSizeUpgradeCostBase 1e9). */
export function warehouseUpgradeCost(level, amount = 1, base = 1e9) {
	let cost = 0;
	for (let index = 0; index < amount; index++) cost += base * 1.07 ** (level + 1 + index);
	return cost;
}

/** Price of the next Advert for a division that has bought `count` (Division.getAdVertCost). */
export function advertCost(count) {
	return 1e9 * 1.06 ** count;
}

/** A warehouse's size: level x 100 x (1 + 0.1 per Smart Storage level) x the division's research storage multiplier (Warehouse.updateSize). */
export function warehouseSize(level, smartStorageLevel, researchMult = 1) {
	return level * 100 * (1 + UPGRADES["Smart Storage"].benefit * smartStorageLevel) * researchMult;
}

/**
 * The quantities of boost materials that give the highest city production multiplier for `space` units of storage: the
 * in-game guide's closed-form Lagrange solution (Documentation -> Corporation -> Boost material), dropping any material whose
 * share comes out negative (small spaces) and solving again. Materials with no factor for this industry are left out.
 * @param {Record<string, number>} factors material -> its factor for the industry (0 or missing: not a boost here)
 * @param {Record<string, number>} sizes   material -> storage size per unit
 * @param {number} space
 * @returns {Record<string, number>} material -> whole units
 */
export function boostQuantities(factors, sizes, space) {
	let names = Object.keys(factors).filter((name) => factors[name] > 0 && sizes[name] > 0);
	const out = Object.fromEntries(Object.keys(factors).map((name) => [name, 0]));
	if (!(space > 0)) return out;
	while (names.length) {
		const totalFactor = names.reduce((sum, name) => sum + factors[name], 0);
		const totalSize = names.reduce((sum, name) => sum + sizes[name], 0);
		const spaceOf = Object.fromEntries(names.map((name) => {
			const own = factors[name];
			const others = totalFactor - own;
			const otherSizes = totalSize - sizes[name];
			return [name, (space - 500 * (sizes[name] / own * others - otherSizes)) / (totalFactor / own)];
		}));
		const negative = names.filter((name) => spaceOf[name] < 0);
		if (!negative.length) {
			for (const name of names) out[name] = Math.floor(spaceOf[name] / sizes[name]);
			return out;
		}
		names = names.filter((name) => !negative.includes(name));
	}
	return out;
}

/** One city's production multiplier from its boost materials (Division.calculateProductionFactors, before the ^0.73). */
export function cityMult(factors, quantities) {
	let mult = 1;
	for (const [name, factor] of Object.entries(factors)) if (factor > 0) mult *= (0.002 * (quantities[name] ?? 0) + 1) ** factor;
	return mult;
}

/** The division's production multiplier from every city's boosts: the sum of each city's multiplier ^0.73, at least 1. */
export function divisionProductionMult(cityMults) {
	const sum = cityMults.reduce((total, mult) => total + mult ** 0.73, 0);
	return Math.max(1, sum);
}

/** Tea's flat energy gain (OfficeSpace.process), capped at the office's maximum: tea bought less than this below it is partly wasted. */
export const TEA_ENERGY = 2;

/**
 * The office's energy and morale multiplier each cycle (OfficeSpace.process): 1.002 under 9 employees; from 9, 1 plus
 * 0.002 x 9 x min(1/9, interns/employees - 1/9), less 0.001 while the corporation's funds are negative and the division is
 * losing money. With no interns that is 0.998: energy and morale fall about 0.2% a cycle.
 */
export function officePerfMult(employees, interns = 0, losing = false) {
	if (!(employees > 0)) return 1;
	if (employees < 9) return 1.002;
	return 1 + 0.002 * Math.min(1 / 9, interns / employees - 1 / 9) * 9 - (losing ? 0.001 : 0);
}

/**
 * Party spend per employee that brings average morale from `morale` back to `maxMorale` in one cycle (Documentation ->
 * Corporation -> Office: (a k + x/1e6)(1 + x/1e7) = b, solved for x), k being the office's perfMult (officePerfMult).
 */
export function partyCostPerEmployee(morale, maxMorale, perfMult = 1) {
	const ak = morale * perfMult;
	if (ak >= maxMorale) return 0;
	return 500e3 * (Math.sqrt((ak - 10) ** 2 + 40 * maxMorale) - ak - 10);
}

/** Investment round shares and multipliers (data/Constants.ts fundingRoundShares / fundingRoundMultiplier); round is 1-based. */
export const FUNDING_ROUNDS = [{ shares: 0.1, mult: 3 }, { shares: 0.35, mult: 2 }, { shares: 0.25, mult: 2 }, { shares: 0.2, mult: 1.5 }];

/** What an offer of round `round` (1-4) is for a valuation (Corporation.getInvestmentOffer). */
export function offerFor(valuation, round) {
	const entry = FUNDING_ROUNDS[round - 1];
	return entry ? valuation * entry.shares * entry.mult : 0;
}

/**
 * Dividends the player receives per market cycle (Corporation.getCycleDividends): the owned share of rate x profit x 10 s,
 * raised to (1 - tribute modifier).
 */
export function playerDividends(profitPerSecond, rate, ownedShares, totalShares, tributeModifier) {
	const total = rate * profitPerSecond * 10;
	if (!(total > 0) || !(totalShares > 0)) return 0;
	return (ownedShares * total / totalShares) ** (1 - tributeModifier);
}

/** Each office and each warehouse multiplies the valuation by 1.1^(1/12) (Corporation.determineCycleValuation). */
export const VALUATION_PER_FACILITY = 1.0079741404289038;

/**
 * The tribute on dividends (Corporation.tributeModifier, "dividendTax" before v3.0.0): 1.15 - the BitNode's CorporationSoftcap,
 * less 0.05 with Shady Accounting and 0.1 with Government Partnership. For when the corporation info lacks the field.
 */
export function tributeFor(softcap, unlocks = {}) {
	return 1.15 - softcap - (unlocks["Shady Accounting"] ? 0.05 : 0) - (unlocks["Government Partnership"] ? 0.1 : 0);
}

/**
 * What one more dollar paid out brings the player, when `paidPerCycle` of the cycle's profit is already paid out: the slope
 * of getCycleDividends, (owned x paid)^(1 - tribute), so (1 - tribute) x owned^(1 - tribute) x paid^-tribute. The tribute
 * makes each further dollar worth less; with none it is the owned share.
 */
export function marginalDividend(paidPerCycle, owned, tribute) {
	if (!(owned > 0)) return 0;
	if (!(tribute > 0)) return owned;
	if (!(paidPerCycle > 0)) return Infinity;
	return (1 - tribute) * owned ** (1 - tribute) * paidPerCycle ** -tribute;
}

/**
 * What one dollar kept in a public corporation adds to the market value of the player's shares: kept funds raise the cycle
 * valuation by 1.008^(offices + warehouses) x the BitNode's CorporationValuation (determineCycleValuation), and the market cap
 * is valuation x (0.5 + sqrt(owned share)) (getTargetSharePrice), of which the player holds the owned share. Selling shares
 * turns that value into cash with no tribute.
 */
export function keptValue(owned, facilities, valuationMult = 1) {
	if (!(owned > 0)) return 0;
	return owned * (0.5 + Math.sqrt(owned)) * VALUATION_PER_FACILITY ** Math.max(0, facilities) * valuationMult;
}

/**
 * The most a cycle can pay out while each further dollar still brings the player more as a dividend than it adds to their
 * shares kept (marginalDividend = kept, solved for the payout): ((1 - tribute) x owned^(1 - tribute) / kept)^(1 / tribute).
 * With no tribute the slope is flat: everything (Infinity) when the owned share beats `kept`, else nothing.
 */
export function payoutLimit(owned, tribute, kept) {
	if (!(owned > 0)) return 0;
	if (!(kept > 0)) return Infinity;
	if (!(tribute > 0)) return owned > kept ? Infinity : 0;
	if (tribute >= 1) return 0;
	return ((1 - tribute) * owned ** (1 - tribute) / kept) ** (1 / tribute);
}

/**
 * The share price the market moves towards (Corporation.getTargetSharePrice): valuation x (0.5 + sqrt(the CEO's owned share))
 * over all shares. Selling lowers the owned share and with it this target.
 */
export function targetSharePrice(valuation, ownedShares, totalShares) {
	if (!(totalShares > 0)) return 0;
	return valuation * (0.5 + Math.sqrt(Math.max(0, ownedShares / totalShares))) / totalShares;
}

/**
 * What selling `count` of the player's shares pays (Corporation.calculateShareSale, no tribute): the current price for each
 * batch of `perUpdate` (sharesPerPriceUpdate, 1m), then the price moves 0.5% towards the target for the owned share left.
 * The game's count of shares left before the next price step isn't readable, so the first step is taken as a full batch
 * (at most one step off). Returns { proceeds, price } (the price after the sale).
 * @param {number} count
 * @param {{ sharePrice: number, valuation: number, numShares: number, totalShares: number }} corp
 */
export function shareSaleProceeds(count, corp, perUpdate = 1e6) {
	let remaining = Math.max(0, Math.floor(count));
	let price = corp.sharePrice;
	let proceeds = 0;
	let sold = 0;
	const steps = Math.ceil(remaining / perUpdate);
	for (let step = 0; step < steps; step++) {
		if (remaining < perUpdate) {
			proceeds += price * remaining;
			break;
		}
		proceeds += price * perUpdate;
		remaining -= perUpdate;
		sold += perUpdate;
		const target = targetSharePrice(corp.valuation, corp.numShares - sold, corp.totalShares);
		price *= price <= target ? 1.005 : 0.995;
	}
	return { proceeds, price };
}

/**
 * The fewest of the player's shares whose sale raises `cash`, at most all but one (the game won't sell the last); `Infinity`
 * asks for all but one. Returns { shares, proceeds }; shares 0 when nothing is needed or nothing can be sold.
 * @param {number} cash
 * @param {{ sharePrice: number, valuation: number, numShares: number, totalShares: number }} corp
 */
export function sharesForCash(cash, corp, perUpdate = 1e6) {
	const most = Math.max(0, Math.floor(corp.numShares) - 1);
	if (!(cash > 0) || most === 0 || !(corp.sharePrice > 0)) return { shares: 0, proceeds: 0 };
	const all = shareSaleProceeds(most, corp, perUpdate).proceeds;
	if (all <= cash) return { shares: most, proceeds: all };
	let low = 0;
	let high = most;
	while (high - low > 1) {
		const mid = Math.floor((low + high) / 2);
		if (shareSaleProceeds(mid, corp, perUpdate).proceeds >= cash) high = mid;
		else low = mid;
	}
	return { shares: high, proceeds: shareSaleProceeds(high, corp, perUpdate).proceeds };
}
