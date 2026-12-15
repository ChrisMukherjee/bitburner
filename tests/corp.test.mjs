// The corporation's formulas (corp/formulas.js), the planner's rules (corp/plan.js), the capability helper
// (utils/corporation.js) and the startup ready check (corp/ready.js). The manager's loop against a simulated corporation
// is in tests/corp-sim.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { CITIES as SIM_CITIES, INDUSTRIES, SIZES, PRICES } from "./support/fake-corp.mjs";
import { loadConfig } from "/utils/config.js";
import {
	UPGRADES, upgradeCost, officeUpgradeCost, warehouseUpgradeCost, advertCost, warehouseSize, boostQuantities, cityMult,
	divisionProductionMult, partyCostPerEmployee, FUNDING_ROUNDS, offerFor, playerDividends, BOOSTS, officePerfMult, TEA_ENERGY,
	VALUATION_PER_FACILITY, tributeFor, marginalDividend, keptValue, payoutLimit, targetSharePrice, shareSaleProceeds, sharesForCash,
} from "/corp/formulas.js";
import {
	CITIES, packBatches, distribute, acceptOffer, offerGrowth, dividendRate, priceStep, exportRoutes, researchPhase, planCorp,
	newMemory, nextProductName, readDivisionCalls, assembleSnapshot, activeRoles, officeUpkeep, internsPay, workerValue,
	dividendWorth, ownerRate, shareCash, lastSaleNote, shareKeep, newMemory as freshMemory,
} from "/corp/plan.js";
import { readShareCash } from "/utils/corp-shares.js";
import { main as sellSharesMain } from "/corp/workers/sell-shares.js";
import { corpApiFromInfo, seedMoneyFromInfo, corpApisFreeFromInfo, createRefusal } from "/utils/corporation.js";
import { corpReady } from "/corp/ready.js";

const config = loadConfig(fakeNs());
const settings = config.corp;
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-9 + 1e-9, `${message}: ${actual} vs ${expected}`);

// ---- formulas (game)
test("game: a levelled upgrade's price for several levels is the sum of each level's base x mult^level", () => {
	for (const name of Object.keys(UPGRADES)) {
		const { base, mult } = UPGRADES[name];
		const each = [5, 6, 7].reduce((sum, level) => sum + base * mult ** level, 0);
		close(upgradeCost(name, 5, 3), each, name);
	}
});

test("game: office growth price (calculateOfficeSizeUpgradeCost) adds up step by step, and 3 -> 6 costs 4e9 x 1.09 / 0.09 x 0.09", () => {
	close(officeUpgradeCost(3, 6), officeUpgradeCost(3, 3) + officeUpgradeCost(6, 3), "growing 3 then 3 costs what growing 6 at once does");
	close(officeUpgradeCost(3, 3), 4e9 / 0.09 * 1.09 * 0.09, "the formula at size 3, +3");
	assert.equal(officeUpgradeCost(3, 0), 0);
});

test("game: warehouse levels cost 1e9 x 1.07^(level+1) each; adverts 1e9 x 1.06^count; size is level x 100 x Smart Storage", () => {
	close(warehouseUpgradeCost(1, 2), 1e9 * 1.07 ** 2 + 1e9 * 1.07 ** 3, "two levels above level 1");
	close(advertCost(3), 1e9 * 1.06 ** 3, "the fourth advert");
	close(warehouseSize(3, 2), 3 * 100 * 1.2, "level 3 with Smart Storage 2");
});

test("game: the party that restores morale solves (morale x perf + x/1e6)(1 + x/1e7) = max", () => {
	for (const [morale, max, perf] of [[80, 100, 1], [95, 100, 1.002], [50, 120, 1]]) {
		const x = partyCostPerEmployee(morale, max, perf);
		close((morale * perf + x / 1e6) * (1 + x / 1e7), max, `morale ${morale} -> ${max}`);
	}
	assert.equal(partyCostPerEmployee(100, 100), 0, "no party at full morale");
});

test("game: office perfMult is 1.002 under 9 employees, else 1 + 0.002 x 9 x min(1/9, interns/employees - 1/9), less 0.001 when losing", () => {
	assert.equal(officePerfMult(8), 1.002, "under 9 employees energy and morale grow");
	close(officePerfMult(18), 0.998, "no interns: 0.2% lost a cycle");
	close(officePerfMult(18, 2), 1, "a ninth interns holds them");
	close(officePerfMult(18, 4), 1.002, "two ninths regrow them");
	close(officePerfMult(18, 9), 1.002, "capped at 1/9 above the ninth");
	close(officePerfMult(18, 2, true), 0.999, "negative funds and a losing division take 0.001");
	assert.equal(officePerfMult(0), 1, "an empty office");
	assert.equal(TEA_ENERGY, 2, "tea's flat energy gain");
});

test("game: investment offers are valuation x the round's share x its multiplier; dividends are the owned share ^ (1 - tribute)", () => {
	FUNDING_ROUNDS.forEach((round, index) => close(offerFor(1e12, index + 1), 1e12 * round.shares * round.mult, `round ${index + 1}`));
	assert.equal(offerFor(1e12, 5), 0, "there is no fifth round");
	close(playerDividends(1e6, 0.5, 1e9, 1.5e9, 0.15), (1e9 * 0.5 * 1e6 * 10 / 1.5e9) ** 0.85, "half of 10s of $1m/s profit, two thirds owned");
	assert.equal(playerDividends(-5, 0.5, 1, 1, 0.1), 0);
});

test("game: the tribute is 1.15 - CorporationSoftcap, less 0.05 for Shady Accounting and 0.1 for Government Partnership", () => {
	close(tributeFor(1), 0.15, "BitNode 3 (softcap 1)");
	close(tributeFor(0.9), 0.25, "a softcap of 0.9");
	close(tributeFor(1, { "Shady Accounting": true }), 0.1, "Shady Accounting");
	close(tributeFor(1, { "Shady Accounting": true, "Government Partnership": true }), 0, "both: no tribute in BitNode 3");
});

test("game: marginalDividend is the slope of the player's dividend; keptValue the slope of the player's shares' market value", () => {
	const owned = 0.1 / 1.5;
	for (const tribute of [0, 0.1, 0.15, 0.25]) {
		for (const paid of [1e6, 2.5e8, 1e11]) {
			// playerDividends takes profit per second and a rate; paying `paid` a cycle is rate 1 of paid/10 per second.
			const at = (x) => playerDividends(x / 10, 1, owned, 1, tribute);
			const slope = (at(paid * 1.0001) - at(paid * 0.9999)) / (paid * 0.0002);
			assert.ok(Math.abs(marginalDividend(paid, owned, tribute) / slope - 1) < 1e-6, `tribute ${tribute}, ${paid} paid: ${marginalDividend(paid, owned, tribute)} vs ${slope}`);
		}
	}
	// Player's shares at the target price: owned x valuation x (0.5 + sqrt(owned)); the valuation's funds term is funds x
	// 1.008^facilities x CorporationValuation (determineCycleValuation, public).
	const facilities = 36;
	const worth = (funds) => owned * funds * VALUATION_PER_FACILITY ** facilities * 1.5 * (0.5 + Math.sqrt(owned));
	close(keptValue(owned, facilities, 1.5), (worth(2e9) - worth(1e9)) / 1e9, "a dollar kept, per the share price formula");
	close(VALUATION_PER_FACILITY ** 12, 1.1, "12 offices and warehouses (a full division) add 10%");
});

test("payoutLimit pays out exactly while one more dollar paid brings the player more than it adds kept", () => {
	const owned = 0.1 / 1.5;
	for (const tribute of [0.05, 0.15]) {
		for (const kept of [0.001, 0.01, 0.05]) {
			const limit = payoutLimit(owned, tribute, kept);
			close(marginalDividend(limit, owned, tribute), kept, `at the limit the two are equal (tribute ${tribute}, kept ${kept})`);
			assert.ok(marginalDividend(limit * 0.9, owned, tribute) > kept && marginalDividend(limit * 1.1, owned, tribute) < kept, "more below it, less above it");
		}
	}
	assert.equal(payoutLimit(0.2, 0, 0.1), Infinity, "no tribute: a flat slope, everything when the owned share beats keeping");
	assert.equal(payoutLimit(0.05, 0, 0.1), 0, "no tribute: nothing when keeping is worth more");
	assert.equal(payoutLimit(0, 0.15, 0.1), 0, "no shares: nothing reaches the player");
	assert.equal(ownerRate(0, { owned: 0.5, tribute: 0, kept: 0.1 }), 0, "no profit: nothing");
	assert.equal(ownerRate(1e9, { owned: 0.5, tribute: 0, kept: 0.1 }), 1, "capped at the whole profit");
});

test("game: a share sale pays the price per million shares, the price stepping 0.5% towards valuation x (0.5 + sqrt(owned)) / shares", () => {
	const corp = { sharePrice: 100, valuation: 1e12, numShares: 0.1e9, totalShares: 1.5e9 };
	close(targetSharePrice(1e12, 0.1e9, 1.5e9), 1e12 * (0.5 + Math.sqrt(0.1 / 1.5)) / 1.5e9, "the target");
	close(shareSaleProceeds(500e3, corp).proceeds, 100 * 500e3, "less than one batch: all at today's price");
	// The price (100) is above the target (~505), so it rises; below, it falls.
	const two = shareSaleProceeds(2e6, corp);
	close(two.proceeds, 100 * 1e6 + 100 * 1.005 * 1e6, "the second million at 0.5% more (below the target)");
	close(two.price, 100 * 1.005 ** 2, "and the price after both steps");
	const high = { ...corp, sharePrice: 1000 };
	close(shareSaleProceeds(2e6, high).proceeds, 1000 * 1e6 + 1000 * 0.995 * 1e6, "above the target the price falls 0.5% a step");
	assert.equal(shareSaleProceeds(0, corp).proceeds, 0);
});

test("sharesForCash sells the fewest shares that raise the sum, never the last share", () => {
	const corp = { sharePrice: 700, valuation: 1e12, numShares: 0.1e9, totalShares: 1.5e9 };
	for (const cash of [1e3, 5e9, 3e10]) {
		const { shares, proceeds } = sharesForCash(cash, corp);
		assert.ok(proceeds >= cash, `${cash}: raised ${proceeds}`);
		assert.ok(shareSaleProceeds(shares - 1, corp).proceeds < cash, `${cash}: one share fewer would not do`);
	}
	const all = sharesForCash(Infinity, corp);
	assert.equal(all.shares, 0.1e9 - 1, "everything asked: all but one");
	assert.deepEqual(sharesForCash(0, corp), { shares: 0, proceeds: 0 }, "nothing needed");
	assert.deepEqual(sharesForCash(1e9, { ...corp, numShares: 1 }), { shares: 0, proceeds: 0 }, "only the last share left");
});

test("game: boost materials from the guide's closed form: within the space, best mix (no small move of space between two raises production)", () => {
	const factors = Object.fromEntries(Object.entries(BOOSTS).map(([material, key]) => [material, INDUSTRIES.Agriculture[key]]));
	for (const space of [50, 500, 5000]) {
		const units = boostQuantities(factors, SIZES, space);
		const used = Object.entries(units).reduce((sum, [material, count]) => sum + count * SIZES[material], 0);
		assert.ok(used <= space + 1e-9, `uses at most the space (${used} of ${space})`);
		assert.ok(Object.values(units).every((count) => count >= 0 && Number.isInteger(count)));
		const best = cityMult(factors, units);
		for (const from of Object.keys(units)) {
			for (const to of Object.keys(units)) {
				if (from === to || units[from] < 1) continue;
				const moved = { ...units };
				const room = Math.min(units[from], Math.ceil(space * 0.01 / SIZES[from]));
				moved[from] -= room;
				moved[to] += Math.floor(room * SIZES[from] / SIZES[to]);
				assert.ok(cityMult(factors, moved) <= best * (1 + 1e-6), `moving ${from} space to ${to} at ${space} does not do better`);
			}
		}
	}
	assert.deepEqual(boostQuantities({ Hardware: 0, Robots: 0.5 }, SIZES, 100), { Hardware: 0, Robots: 200 }, "a material with no factor gets nothing");
});

test("game: a division's production multiplier sums each city's ^0.73 and is at least 1", () => {
	close(divisionProductionMult([16, 16]), 2 * 16 ** 0.73, "two cities");
	assert.equal(divisionProductionMult([]), 1);
});

// ---- capability helper
test("game: the Corporation API works in BitNode 3 or with Source-File 3; seed money only in BitNode 3; free APIs in BitNode 3 or at SF3.3", () => {
	const info = (node, sf3) => ({ currentNode: node, ownedSF: new Map(sf3 ? [[3, sf3]] : []) });
	assert.equal(corpApiFromInfo(info(3, 0)), true);
	assert.equal(corpApiFromInfo(info(1, 1)), true);
	assert.equal(corpApiFromInfo(info(1, 0)), false);
	assert.equal(seedMoneyFromInfo(info(1, 3)), false);
	assert.equal(corpApisFreeFromInfo(info(1, 2)), false);
	assert.equal(corpApisFreeFromInfo(info(1, 3)), true);
	assert.match(createRefusal("DisabledBySoftCap"), /does not allow/);
});

test("corpReady: off with the kill switch or without the API; on with a corporation, on seed money, or once cash covers selfFundCash x $150b", () => {
	const ns = ({ node = 3, sf = [], has = false, check = "Success", money = 0 }) => fakeNs({
		money, overrides: {
			getResetInfo: () => ({ currentNode: node, ownedSF: new Map(sf) }),
			corporation: { hasCorporation: () => has, canCreateCorporation: () => check },
		},
	});
	assert.equal(corpReady(ns({}), config), true, "BitNode 3: seed money");
	assert.equal(corpReady(ns({}), { corp: { ...settings, enabled: false } }), false, "kill switch");
	assert.equal(corpReady(ns({ node: 1 }), config), false, "no Source-File 3");
	assert.equal(corpReady(ns({ node: 1, sf: [[3, 1]], has: true }), config), true, "a corporation exists");
	assert.equal(corpReady(ns({ node: 9, check: "DisabledBySoftCap" }), config), false, "the game refuses");
	const cost = 150e9 * settings.selfFundCash;
	assert.equal(corpReady(ns({ node: 1, sf: [[3, 1]], money: cost - 1 }), config), false, "short of selfFundCash x the price");
	assert.equal(corpReady(ns({ node: 1, sf: [[3, 1]], money: cost }), config), true);
	assert.equal(corpReady(ns({ node: 1, sf: [[3, 1]], money: cost }), { corp: { ...settings, selfFund: false } }), false, "selfFund off");
});

// ---- running calls
test("packBatches keeps the calls in order, charges each function once per batch, and never goes over the RAM (except a lone call)", () => {
	const cost = (name) => (name.startsWith("get") ? 10 : 20);
	const calls = [["getA"], ["getA"], ["doB"], ["getC"], ["doB"], ["doD"], ["getA"]];
	const batches = packBatches(calls, cost, 45, 1.6);
	assert.deepEqual(batches.flatMap((batch) => batch.calls), calls, "order and every call kept");
	for (const batch of batches) {
		const names = [...new Set(batch.calls.map((call) => call[0]))];
		close(batch.ram, 1.6 + names.reduce((sum, name) => sum + cost(name), 0), "base + each distinct function once");
		assert.ok(batch.ram <= 45);
	}
	assert.deepEqual(packBatches([["doHuge"]], () => 100, 45, 1.6), [{ calls: [["doHuge"]], ram: 101.6 }], "a call that fits nowhere still gets a batch");
});

test("readDivisionCalls reads materials only where the last pass found a warehouse (all cities when nothing is known yet)", () => {
	const divisions = { Agriculture: { industry: "Agriculture", cities: ["Sector-12", "Aevum"], products: [], makesProducts: false } };
	const all = readDivisionCalls(divisions, INDUSTRIES, { office: true, warehouse: true });
	const some = readDivisionCalls(divisions, INDUSTRIES, { office: true, warehouse: true }, { Agriculture: ["Sector-12"] });
	const cities = (calls) => [...new Set(calls.filter((call) => call[0] === "corporation.getMaterial").map((call) => call[2]))];
	assert.deepEqual(cities(all), ["Sector-12", "Aevum"]);
	assert.deepEqual(cities(some), ["Sector-12"]);
	assert.ok(some.some((call) => call[0] === "corporation.getWarehouse" && call[2] === "Aevum"), "the warehouse itself is still checked");
	const none = readDivisionCalls(divisions, INDUSTRIES, { office: false, warehouse: false });
	assert.ok(none.every((call) => call[0] === "corporation.hasResearched"), "without the APIs only research is read");
});

test("assembleSnapshot puts each result in its place and leaves failed reads out", () => {
	const calls = [["corporation.getCorporation"], ["corporation.getWarehouse", "Agri", "Aevum"], ["corporation.getMaterial", "Agri", "Sector-12", "Food"]];
	const snap = assembleSnapshot(calls, [{ ok: true, value: { funds: 5 } }, { ok: false, error: "no warehouse" }, { ok: true, value: { stored: 3 } }]);
	assert.equal(snap.corp?.funds, 5);
	assert.deepEqual(snap.divisions.Agri.warehouses, {});
	assert.equal(snap.divisions.Agri.materials["Sector-12"].Food.stored, 3);
});

// ---- rules
test("distribute splits people by weight, exactly, the remainder to the largest fractions", () => {
	assert.deepEqual(distribute(10, { Operations: 1, Engineer: 2, Business: 1, Management: 1 }), { Operations: 2, Engineer: 4, Business: 2, Management: 2 });
	for (const count of [0, 1, 7, 33]) {
		const out = distribute(count, { a: 1, b: 1, c: 3 });
		assert.equal(Object.values(out).reduce((sum, value) => sum + value, 0), count);
	}
});

test("divisions by round: the material division from round 1, the support division from 2, the product division from 3", () => {
	assert.deepEqual(activeRoles(1, settings), ["materials"]);
	assert.deepEqual(activeRoles(2, settings), ["materials", "support"]);
	assert.deepEqual(activeRoles(5, settings), ["materials", "support", "product"]);
	assert.deepEqual(activeRoles(3, { ...settings, industries: { ...settings.industries, support: "" } }), ["materials", "product"], "an empty role is skipped");
});

test("acceptOffer: waits for the setup, the research target and a slowing offer; maxHours and a stuck setup take it anyway", () => {
	const base = { setupDone: true, stuck: false, rpDone: true, growth: 0.05, waited: false, minGrowth: 0.2 };
	assert.equal(acceptOffer(base).accept, true, "growth below the hurdle");
	assert.equal(acceptOffer({ ...base, growth: 0.5 }).accept, false, "still growing fast");
	assert.equal(acceptOffer({ ...base, growth: null }).accept, false, "growth not measured yet");
	assert.equal(acceptOffer({ ...base, rpDone: false }).accept, false, "research below the target");
	assert.equal(acceptOffer({ ...base, rpDone: false, waited: true }).accept, true, "the round's longest wait is over");
	assert.equal(acceptOffer({ ...base, setupDone: false, waited: true }).accept, false, "never before the setup...");
	assert.equal(acceptOffer({ ...base, setupDone: false, stuck: true }).accept, true, "...unless only the offer can pay for it");
});

test("offerGrowth is null until the history spans the window, then the relative growth per hour", () => {
	const window = 10 * 60_000;
	assert.equal(offerGrowth([{ t: 0, funds: 100 }, { t: 60_000, funds: 110 }], 60_000, window), null);
	close(offerGrowth([{ t: 0, funds: 100 }, { t: window, funds: 110 }], window, window) ?? NaN, 0.1 * 6, "10% in 10 minutes is 60% an hour");
});

test("dividendRate keeps enough profit for the upkeep every cycle and the next want within the wait, pays out the rest up to maxRate", () => {
	assert.equal(dividendRate(0, 1e9, 60, 0.9), 0, "no profit, no dividends");
	assert.equal(dividendRate(1e9, 0, 60, 0.9), 0.9, "nothing wanted: the most allowed");
	assert.equal(dividendRate(1e9, 30e9, 60, 0.9), 0.5, "half of 60 cycles' profit pays for the want");
	assert.equal(dividendRate(1e9, 100e9, 60, 0.9), 0, "a want bigger than the wait's profit keeps everything");
	assert.equal(dividendRate(1e9, 0, 60, 0.9, 0.3e9), 0.7, "the upkeep each cycle is kept even with nothing else wanted");
	assert.equal(dividendRate(1e9, 30e9, 60, 0.9, 0.3e9), 0.2, "upkeep plus the want's share of each cycle");
	const odd = dividendRate(3e9, 0, 60, 0.9, 1e9);
	assert.ok((1 - odd) * 3e9 >= 1e9, `rounded down, never keeping less than the upkeep: ${odd}`);
});

test("officeUpkeep: tea's +2 and a keepUpWithin party spread over the cycles the game's energy and morale loss takes", () => {
	const office = { numEmployees: 18, maxEnergy: 100, maxMorale: 100 };
	const perf = officePerfMult(18);
	const loss = 100 * (1 - perf) + 0.001;
	const expected = 18 * (500e3 * loss / TEA_ENERGY + partyCostPerEmployee(100 - settings.keepUpWithin, 100, perf) * loss / settings.keepUpWithin);
	close(officeUpkeep(office, perf, 500e3, settings.keepUpWithin), expected, "18 people, no interns");
	close(officeUpkeep({ ...office, numEmployees: 36 }, perf, 500e3, settings.keepUpWithin), 2 * expected, "twice the people, twice the upkeep");
	const held = officeUpkeep(office, officePerfMult(18, 2), 500e3, settings.keepUpWithin);
	assert.ok(held < expected / 100, `a ninth interns leaves only the random loss: ${held} vs ${expected}`);
	assert.equal(officeUpkeep({ ...office, numEmployees: 0 }, 1, 500e3, 0.5), 0, "an empty office");
});

test("priceStep finds the highest price that still sells what is made (a market that takes up to 1.5 x made x (5/k)^2)", () => {
	const kStar = 5;
	const limit = kStar * Math.sqrt(1.5); // where the market takes exactly what is made
	const entry = { k: 1, dir: 0, step: settings.price.step };
	let stored = 0;
	const made = 100;
	const ks = [];
	for (let cycle = 0; cycle < 200; cycle++) {
		const available = stored + made;
		const sold = Math.min(available, entry.k <= kStar ? available : (made * 1.5) * (kStar / entry.k) ** 2);
		stored = available - sold;
		priceStep(entry, [{ stored, productionAmount: made / 10, actualSellAmount: sold / 10 }], settings.price);
		ks.push(entry.k);
	}
	const late = ks.slice(-50);
	const step = settings.price.step;
	assert.ok(Math.min(...late) >= limit / step && Math.max(...late) <= limit * step, `stays within one base step of the market's limit (${Math.min(...late)}..${Math.max(...late)})`);
	assert.ok(ks.every((k) => k >= settings.price.minK), "never below the market price");
	// Demand doubles: the old ceiling is wrong now and the price follows
	const kNew = 10;
	for (let cycle = 0; cycle < 200; cycle++) {
		const available = stored + made;
		const sold = Math.min(available, entry.k <= kNew ? available : (made * 1.5) * (kNew / entry.k) ** 2);
		stored = available - sold;
		priceStep(entry, [{ stored, productionAmount: made / 10, actualSellAmount: sold / 10 }], settings.price);
	}
	const newLimit = kNew * Math.sqrt(1.5);
	assert.ok(entry.k >= newLimit / step && entry.k <= newLimit * step, `follows a demand change (${entry.k} for ${newLimit})`);
});

test("exportRoutes: Plants to the product division first, then the support division; the support division's Chemicals back", () => {
	const snap = { industries: INDUSTRIES, divisions: { Agriculture: { industry: "Agriculture" }, Chemical: { industry: "Chemical" }, Tobacco: { industry: "Tobacco" } } };
	const routes = exportRoutes(/** @type {any} */ (snap), { materials: "Agriculture", support: "Chemical", product: "Tobacco" });
	assert.deepEqual(routes, [
		{ from: "Agriculture", material: "Plants", to: ["Tobacco", "Chemical"] },
		{ from: "Chemical", material: "Chemicals", to: ["Agriculture"] },
	]);
});

test("nextProductName takes the next number after the highest", () => {
	assert.equal(nextProductName("Tobacco", []), "Tobacco-1");
	assert.equal(nextProductName("Tobacco", ["Tobacco-3", "Tobacco-7"]), "Tobacco-8");
});

// ---- planCorp
const OFFICE = (size, jobs = {}) => ({ size, numEmployees: Object.values(jobs).reduce((sum, count) => sum + count, 0), avgEnergy: 100, avgMorale: 100, maxEnergy: 100, maxMorale: 100, employeeJobs: jobs });
/** A division as the reads find it, open in `cities` with a warehouse in each. */
function division(name, industry, { cities = SIM_CITIES, size = 4, jobs = { Operations: 1, Engineer: 1, Business: 1, Management: 1 }, rp = 0, adverts = 0, stored = {} } = {}) {
	const data = INDUSTRIES[industry];
	const materials = Object.fromEntries(cities.map((city) => [city, Object.fromEntries(Object.keys(SIZES).map((material) => [material, {
		stored: stored[material] ?? 0, marketPrice: PRICES[material], desiredSellAmount: "MAX", desiredSellPrice: "MP", exports: [], productionAmount: 0, actualSellAmount: 0,
	}]))]));
	return {
		name, industry, awareness: 0, popularity: 0, researchPoints: rp, numAdVerts: adverts, cities: [...cities], products: [], makesProducts: data.makesProducts,
		maxProducts: data.makesProducts ? 3 : 0, lastCycleRevenue: 0, lastCycleExpenses: 0, researched: {},
		offices: Object.fromEntries(cities.map((city) => [city, OFFICE(size, jobs)])),
		warehouses: Object.fromEntries(cities.map((city) => [city, { level: 1, size: 100, sizeUsed: 0, smartSupplyEnabled: true }])),
		materials, productData: {},
	};
}
function snapshot({ funds = 150e9, revenue = 0, expenses = 0, round = 1, offer = 0, unlocks = ["Warehouse API", "Office API", "Smart Supply"], divisions = {} } = {}) {
	return {
		corp: { name: "Corp", funds, revenue, expenses, public: false, numShares: 1e9, totalShares: 1.5e9, valuation: 10e9, dividendRate: 0, divisions: Object.keys(divisions) },
		offer: { funds: offer, shares: 1e8, round }, unlocks: Object.fromEntries(unlocks.map((name) => [name, true])), upgrades: {}, divisions,
		industries: INDUSTRIES, materialSizes: SIZES, maxDivisions: 20,
		constants: { officeInitialCost: 4e9, warehouseInitialCost: 5e9, teaCostPerEmployee: 500e3, bribeThreshold: 100e12, bribeAmountPerReputation: 1e9 },
	};
}
const names = (plan) => plan.calls.map((call) => call[0].replace("corporation.", ""));

test("planCorp without the Office and Warehouse APIs buys them first, and nothing else until it has both", () => {
	const plan = planCorp(/** @type {any} */ (snapshot({ unlocks: [] })), null, config, 1e6);
	assert.deepEqual(plan.calls.slice(0, 2), [["corporation.purchaseUnlock", "Warehouse API"], ["corporation.purchaseUnlock", "Office API"]]);
	const short = planCorp(/** @type {any} */ (snapshot({ funds: 60e9, unlocks: [] })), null, config, 1e6);
	assert.deepEqual(short.calls, [["corporation.purchaseUnlock", "Warehouse API"]], "one API affordable: nothing that needs the other");
});

test("planCorp on a new corporation: the material division, Smart Supply before any new city, and hires onto research while below the round's target", () => {
	const plan = planCorp(/** @type {any} */ (snapshot({ unlocks: ["Warehouse API", "Office API"] })), null, config, 1e6);
	const order = names(plan);
	assert.equal(order[0], "expandIndustry");
	assert.ok(order.indexOf("purchaseUnlock") < order.indexOf("expandCity"), "Smart Supply comes before the cities");
	assert.deepEqual(plan.calls.find((call) => call[0] === "corporation.purchaseUnlock"), ["corporation.purchaseUnlock", "Smart Supply"]);
	assert.equal(plan.calls.filter((call) => call[0] === "corporation.expandCity").length, 5, "the five other cities");
	const hires = plan.calls.filter((call) => call[0] === "corporation.hireEmployee");
	assert.equal(hires.length, 6 * settings.rounds[1].office.materials, "every office filled to the round's size");
	assert.ok(hires.every((call) => call[3] === "Research & Development"), "research points first, as the round's target asks");
});

test("planCorp holds growth spending during a research phase and spends once the target is met", () => {
	const target = settings.rounds[1].rp.materials;
	const below = planCorp(/** @type {any} */ (snapshot({ divisions: { Agriculture: division("Agriculture", "Agriculture", { rp: target / 2, adverts: 2, jobs: { "Research & Development": 4 } }) } })), null, config, 1e6);
	assert.ok(!names(below).some((name) => ["bulkPurchase", "levelUpgrade", "upgradeWarehouse"].includes(name)), "no growth while researching");
	assert.ok(below.lines.some((line) => /research phase/.test(line)));
	const above = planCorp(/** @type {any} */ (snapshot({ divisions: { Agriculture: division("Agriculture", "Agriculture", { rp: target, adverts: 2 }) } })), null, config, 1e6);
	assert.ok(names(above).includes("bulkPurchase"), "boost materials once the target is met");
});

test("researchPhase: the time to the target from the rate measured between passes", () => {
	const snap = snapshot({ divisions: { Agriculture: division("Agriculture", "Agriculture", { rp: 10 }) } });
	const rates = {};
	const first = researchPhase(snap, settings, 1, rates, 0);
	assert.deepEqual(first, { active: true, eta: null, etaSeconds: 0 }, "no rate yet");
	snap.divisions.Agriculture.researchPoints = 15;
	const second = researchPhase(snap, settings, 1, rates, 10_000);
	close(second.etaSeconds, (settings.rounds[1].rp.materials - 15) / 0.5, "5 points in 10 s");
	assert.equal(researchPhase(snap, settings, 3, null, 0).active, false, "no research targets from round 3");
});

test("planCorp keeps the expected loss of a research phase in reserve (the loss per second x the time to the target)", () => {
	const target = settings.rounds[1].rp.materials;
	const make = (rp) => snapshot({ funds: 100e9, expenses: 1e6, divisions: { Agriculture: division("Agriculture", "Agriculture", { rp, adverts: 0, jobs: { "Research & Development": 4 } }) } });
	const memory = newMemory();
	planCorp(/** @type {any} */ (make(0)), memory, config, 0);
	const plan = planCorp(/** @type {any} */ (make(target / 1e4)), memory, config, 10_000);
	// The planner wants adverts (round 1) but holds the loss until the target: target - rp points at rp/10 per second.
	const eta = (target - target / 1e4) / (target / 1e4 / 10);
	const reserve = 1e6 * 10 * settings.reserveCycles + 1e6 * eta;
	assert.ok(reserve > 100e9, "the test's premise: the reserve is more than the funds");
	assert.ok(!names(plan).includes("hireAdVert"), "nothing bought into the reserve");
});

test("planCorp takes an offer when the setup is stuck with no profit to save, but not while profit can pay for it", () => {
	const agri = () => division("Agriculture", "Agriculture", { cities: ["Sector-12"], rp: 100 });
	const stuck = planCorp(/** @type {any} */ (snapshot({ funds: 2e9, offer: 18e9, divisions: { Agriculture: agri() } })), null, config, 1e6);
	assert.ok(names(stuck).includes("acceptInvestmentOffer"), "no profit: the offer is the only way to open the next city");
	const earning = planCorp(/** @type {any} */ (snapshot({ funds: 2e9, offer: 18e9, revenue: 2e5, expenses: 1e5, divisions: { Agriculture: agri() } })), null, config, 1e6);
	assert.ok(!names(earning).includes("acceptInvestmentOffer"), "profit saves for it instead");
	const tiny = planCorp(/** @type {any} */ (snapshot({ funds: 0, offer: 1e9, divisions: { Agriculture: agri() } })), null, config, 1e6);
	assert.ok(!names(tiny).includes("acceptInvestmentOffer"), "an offer that doesn't pay for the next step isn't taken");
});

test("planCorp buys Export with the support division and routes Plants to it", () => {
	const plan = planCorp(/** @type {any} */ (snapshot({ funds: 500e9, round: 2, divisions: { Agriculture: division("Agriculture", "Agriculture", { size: 8, rp: 1000, adverts: 8 }) } })), null, config, 1e6);
	const order = names(plan);
	assert.ok(order.includes("expandIndustry") && plan.calls.some((call) => call[0] === "corporation.purchaseUnlock" && call[1] === "Export"));
	assert.ok(plan.calls.indexOf(plan.calls.find((call) => call[1] === "Export") ?? []) > order.indexOf("expandIndustry"), "Export with the division that needs it");
});

/** A corporation in round 3 with its three divisions set up (offices at the sizes the earlier rounds left, research done). */
function round3({ funds = 50e9, offer = 1e12, isPublic = false, products = {} } = {}) {
	const agri = division("Agriculture", "Agriculture", { size: 8, jobs: { Operations: 2, Engineer: 2, Business: 2, Management: 2 }, rp: 1000 });
	const chem = division("Chemical", "Chemical", { size: 3, jobs: { Operations: 1, Engineer: 1, Business: 1 }, rp: 500 });
	const tob = division("Tobacco", "Tobacco", { size: 3, jobs: { Operations: 1, Engineer: 1, Business: 1 } });
	tob.products = Object.keys(products);
	tob.productData = Object.fromEntries(Object.entries(products).map(([name, rating]) => [name, { "Sector-12": {
		developmentProgress: 100, effectiveRating: rating, desiredSellPrice: "MP", desiredSellAmount: "MAX", stored: 0, productionAmount: 0, actualSellAmount: 0,
	} }]));
	// The guide's exports already in place, so a test sees only what it is about
	for (const city of SIM_CITIES) {
		agri.materials[city].Plants.exports = ["Tobacco", "Chemical"].map((target) => ({ division: target, city, amount: "(IPROD+IINV/10)*(-1)" }));
		chem.materials[city].Chemicals.exports = [{ division: "Agriculture", city, amount: "(IPROD+IINV/10)*(-1)" }];
	}
	const snap = snapshot({ funds, offer, round: 3, unlocks: ["Warehouse API", "Office API", "Smart Supply", "Export"], divisions: { Agriculture: agri, Chemical: chem, Tobacco: tob } });
	snap.corp.public = isPublic;
	return snap;
}

test("products: with every slot full, the lowest-rated product is discontinued and a new one started", () => {
	const plan = planCorp(/** @type {any} */ (round3({ products: { "Tobacco-1": 300, "Tobacco-2": 120, "Tobacco-3": 250 } })), null, config, 1e6);
	assert.deepEqual(plan.calls.filter((call) => call[0] === "corporation.discontinueProduct"), [["corporation.discontinueProduct", "Tobacco", "Tobacco-2"]]);
	const made = plan.calls.find((call) => call[0] === "corporation.makeProduct");
	assert.equal(made?.[3], "Tobacco-4", "the next name after the highest");
	const room = planCorp(/** @type {any} */ (round3({ products: { "Tobacco-1": 300 } })), null, config, 1e6);
	assert.ok(!names(room).includes("discontinueProduct"), "a free slot: nothing discontinued");
});

test("round 3 upgrades: always the cheapest next level", () => {
	const plan = planCorp(/** @type {any} */ (round3()), null, config, 1e6);
	const levels = Object.fromEntries(settings.upgrades.map((name) => [name, 0]));
	const bought = plan.calls.filter((call) => call[0] === "corporation.levelUpgrade" && settings.upgrades.includes(call[1]));
	assert.ok(bought.length > 1, "the test's premise: several levels affordable");
	for (const [, name] of bought) {
		const cheapest = Math.min(...settings.upgrades.map((item) => upgradeCost(item, levels[item])));
		close(upgradeCost(name, levels[name]), cheapest, `${name} at level ${levels[name]} is the cheapest`);
		levels[name]++;
	}
});

test("dummy divisions: bought before going public only while the valuation one adds is worth more than its price", () => {
	const dummy = (snap) => snap.calls.filter((call) => call[0] === "corporation.expandIndustry" && call[1] === settings.industries.dummy);
	assert.equal(dummy(planCorp(/** @type {any} */ (round3({ funds: 500e9, offer: 1e13 })), null, config, 1e6)).length, 1, "a big offer: 10% of it beats the price");
	assert.equal(dummy(planCorp(/** @type {any} */ (round3({ funds: 500e9, offer: 1e11 })), null, config, 1e6)).length, 0, "10% of $100b is less than a six-city division");
	assert.equal(dummy(planCorp(/** @type {any} */ (round3({ funds: 500e9, offer: 1e13, isPublic: true })), null, config, 1e6)).length, 0, "public: no more offers to raise");
	assert.equal(dummy(planCorp(/** @type {any} */ (round3({ funds: 500e9, offer: 1e13 })), null, { corp: { ...settings, dummyDivisions: false } }, 1e6)).length, 0, "switched off");
});

test("exports: routes already in the guide's order are left alone; a wrong order is cancelled and rebuilt", () => {
	const fine = planCorp(/** @type {any} */ (round3()), null, config, 1e6);
	assert.ok(!names(fine).some((name) => /xportMaterial/.test(name)), "nothing to change");
	const snap = round3();
	snap.divisions.Agriculture.materials.Aevum.Plants.exports.reverse();
	const fixed = planCorp(/** @type {any} */ (snap), null, config, 1e6);
	const routes = fixed.calls.filter((call) => /xportMaterial/.test(call[0]));
	assert.deepEqual(routes.map((call) => [call[0].replace("corporation.", ""), call[3]]), [
		["cancelExportMaterial", "Chemical"], ["cancelExportMaterial", "Tobacco"], ["exportMaterial", "Tobacco"], ["exportMaterial", "Chemical"],
	], "only Aevum's Plants, rebuilt product division first");
});

test("morale and energy: a party once more than keepUpWithin below the maximum; tea once all of its +2 counts", () => {
	const low = round3();
	low.divisions.Agriculture.offices.Aevum.avgMorale = 90;
	low.divisions.Agriculture.offices.Aevum.avgEnergy = 90;
	const plan = planCorp(/** @type {any} */ (low), null, config, 1e6);
	assert.deepEqual(plan.calls.filter((call) => /throwParty|buyTea/.test(call[0])).map((call) => [call[0], call[2]]), [["corporation.buyTea", "Aevum"], ["corporation.throwParty", "Aevum"]]);
	const near = round3();
	near.divisions.Agriculture.offices.Aevum.avgMorale = 100 - settings.keepUpWithin / 2;
	assert.ok(!names(planCorp(/** @type {any} */ (near), null, config, 1e6)).includes("throwParty"), "within keepUpWithin: no party");
	const tea = (energy) => { const snap = round3(); snap.divisions.Agriculture.offices.Aevum.avgEnergy = energy; return names(planCorp(/** @type {any} */ (snap), null, config, 1e6)).includes("buyTea"); };
	assert.ok(!tea(100 - (TEA_ENERGY + settings.keepUpWithin) / 2), "less than tea's gain below the maximum: part of it would be lost to the cap");
	assert.ok(tea(100 - TEA_ENERGY), "tea's whole gain below the maximum: tea");
});

test("regression: tea waiting for money is not counted as upkeep again every pass (the dividends kept less and less)", () => {
	const pass = (energy) => {
		const snap = round3({ funds: 0, isPublic: true });
		Object.assign(snap.corp, { revenue: 20e6, expenses: 5e6, dividendRate: 0.9 });
		snap.offer = { funds: 0, shares: 0, round: 5 };
		snap.divisions.Tobacco.offices["Sector-12"] = { ...OFFICE(78, { Operations: 20, Engineer: 20, Business: 18, Management: 20 }), avgEnergy: energy };
		return planCorp(/** @type {any} */ (snap), null, config, 1e6);
	};
	const waiting = pass(95);
	assert.ok(waiting.wants.some((want) => want.what === "tea in Tobacco Sector-12"), "the tea can't be paid for");
	close(waiting.upkeep, pass(100).upkeep, "the upkeep is what the offices cost a cycle, whether or not a cup is waiting");
});

/** A public BitNode 3 corporation after the four rounds: 0.1b of 1.5b shares, `profit` a second, paying `rate`. */
function publicCorp({ profit = 25e6, rate = 0.9, tribute = 0.15, numShares = 0.1e9, totalShares = 1.5e9, funds = 50e9 } = {}) {
	const snap = round3({ funds, isPublic: true });
	Object.assign(snap.corp, { revenue: profit + 5e6, expenses: 5e6, dividendRate: rate, numShares, totalShares, tributeModifier: tribute, valuation: 30e9 });
	snap.offer = { funds: 0, shares: 0, round: 5 };
	return snap;
}
const issued = (plan) => plan.calls.find((call) => call[0] === "corporation.issueDividends")?.[1];

test("regression: a BitNode 3 corporation with 6.7% owned and the 0.15 tribute stops paying 90% dividends (under a cent reached the player)", () => {
	// The first BitNode 3 run paid 90% of $25m/s: about $0.13m/s reached the player, while the payout cut the valuation from
	// about $2.8t to $28b (asset growth x (1 - rate), counted twice) and with it the player's shares and any bribes.
	const snap = publicCorp();
	const worth = /** @type {{ owned: number, tribute: number, kept: number }} */ (dividendWorth(snap));
	const paid = 0.9 * 25e6 * 10;
	assert.ok(playerDividends(25e6, 0.9, 0.1e9, 1.5e9, 0.15) / paid < worth.kept, "the old payout: each dollar brought the player less than it adds to their shares kept");
	const plan = planCorp(/** @type {any} */ (snap), null, config, 1e6);
	assert.equal(issued(plan), 0, "rate set to 0 at once");
	assert.ok(plan.lines.some((line) => /^public: dividends 0% of profit \(paid out, a dollar of profit would bring you .*¢; kept, it adds .*¢ to your shares\)/.test(line)), "the status says why");
});

test("dividends: with no tribute the owned share is compared with what a kept dollar adds to the shares; offices and warehouses tip it", () => {
	// Tribute 0 (both unlocks in BitNode 3): a dollar paid out brings exactly the owned share. Kept, it brings owned x (0.5 +
	// sqrt(owned)) x 1.008^facilities: with a large owned share or many facilities keeping wins.
	const small = publicCorp({ tribute: 0, numShares: 0.05e9, rate: 0 });
	const worth = /** @type {{ owned: number, tribute: number, kept: number }} */ (dividendWorth(small));
	assert.ok(worth.owned > worth.kept, `the round3 corporation's few facilities: paying out wins (${worth.owned} vs ${worth.kept})`);
	assert.equal(issued(planCorp(/** @type {any} */ (small), null, config, 1e6)), settings.dividends.maxRate, "so the need rule decides: nothing else wanted, the most allowed");
	const big = publicCorp({ tribute: 0, numShares: 0.5e9, rate: 0.9 });
	const bigWorth = /** @type {{ owned: number, tribute: number, kept: number }} */ (dividendWorth(big));
	assert.ok(bigWorth.owned < bigWorth.kept, "a third owned: the share price's confidence term makes keeping worth more");
	assert.equal(issued(planCorp(/** @type {any} */ (big), null, config, 1e6)), 0, "so nothing is paid out");
});

test("dividends: the tribute caps the payout where one more dollar is worth more kept; the need rule still caps it below", () => {
	// Tribute 0.01 and 1% owned: the limit is a fixed payout a cycle (payoutLimit, about $0.2t here), so a profit of 2.5x it
	// puts the rate at 40%, far above what the need rule keeps for tea and the next purchase.
	const snap = publicCorp({ tribute: 0.01, numShares: 0.015e9, rate: 0 });
	const worth = /** @type {{ owned: number, tribute: number, kept: number }} */ (dividendWorth(snap));
	const limit = payoutLimit(worth.owned, worth.tribute, worth.kept);
	Object.assign(snap.corp, { revenue: limit * 2.5 / 10 + 5e6, expenses: 5e6 });
	const limitRate = ownerRate(limit * 2.5, worth);
	close(limitRate, 0.4, "the limit over the cycle's profit");
	assert.equal(issued(planCorp(/** @type {any} */ (snap), null, config, 1e6)), Math.floor(limitRate * 100 + 1e-9) / 100, "the limit, whole percent");
});

test("dividends: weighOwnership false is the kill switch (pay out what isn't needed); missing fields fall back to the game's rules", () => {
	const off = { ...config, corp: { ...settings, dividends: { ...settings.dividends, weighOwnership: false } } };
	assert.equal(issued(planCorp(/** @type {any} */ (publicCorp({ rate: 0 })), null, off, 1e6)), settings.dividends.maxRate, "the need rule alone: nothing wanted, the most allowed");
	const noTribute = publicCorp();
	delete noTribute.corp.tributeModifier;
	close(/** @type {any} */ (dividendWorth(noTribute)).tribute, 0.15, "no tributeModifier and no multipliers: softcap 1");
	noTribute.mults = { CorporationSoftcap: 0.9 };
	noTribute.unlocks["Shady Accounting"] = true;
	close(/** @type {any} */ (dividendWorth(noTribute)).tribute, 0.2, "from the BitNode's softcap and the unlocks bought");
	const noShares = publicCorp({ rate: 0 });
	delete noShares.corp.totalShares;
	assert.equal(dividendWorth(noShares), null, "no share counts: nothing to weigh");
	assert.equal(issued(planCorp(/** @type {any} */ (noShares), null, config, 1e6)), settings.dividends.maxRate, "so the need rule decides");
});

test("the shares line says when the owned share fell because the player sold, from the recorded sales (the corporation never issues shares)", () => {
	const snap = /** @type {any} */ (publicCorp());
	Object.assign(snap.corp, { sharePrice: 600, shareSaleCooldown: 0 });
	const now = 1e9;
	const without = planCorp(snap, null, config, now).lines.find((line) => line.startsWith("shares:")) ?? "";
	assert.ok(!/last sale/.test(without), "no recorded sale: nothing to explain");
	snap.shareSales = [{ time: now - 90 * 60_000, shares: 8.6e7, proceeds: 120e9, ownedBefore: 0.067, ownedAfter: 0.009 }];
	const line = planCorp(snap, null, config, now).lines.find((entry) => entry.startsWith("shares:")) ?? "";
	assert.match(line, /last sale 90 min ago: 6\.7% to 0\.9% for \$120/, "the drop is attributed to the sale, with when and what it raised");
	assert.equal(lastSaleNote([], now), "");
	assert.equal(lastSaleNote(undefined, now), "", "no record: nothing");
});

test("shares are counted for the augment planner at their sale value less what the stake would grow by the end of the run; kill switch", () => {
	const snap = /** @type {any} */ (publicCorp());
	Object.assign(snap.corp, { sharePrice: 600, shareSaleCooldown: 0, valuation: 1e12 });
	snap.bitnodeHours = 10;
	const hour = 3.6e6;
	const memory = freshMemory();
	const first = planCorp(snap, memory, config, 1e9);
	close(first.shares.cash, first.shares.proceeds, "valuation growth not measured yet: counted at the sale value");
	snap.corp.valuation = 1.1e12; // +10% over the window below
	const grown = planCorp(snap, memory, config, 1e9 + 2 * hour);
	const growth = 0.1 / 2 * 1e12 / 1e12; // relative growth per hour over the 2 h window
	close(grown.shares.cash, grown.shares.proceeds / (1 + growth * 10), "1 / (1 + growth per hour x hours the BitNode has run)");
	assert.ok(grown.shares.cash < grown.shares.proceeds, "a growing stake is worth more held than its sale value, so fewer shares are sold for the batch");
	assert.ok(grown.lines.some((line) => /counted as/.test(line)), "the status says the stake is counted below its sale value");
	snap.corp.valuation = 0.9e12;
	const shrinking = planCorp(snap, memory, config, 1e9 + 4 * hour);
	close(shrinking.shares.cash, shrinking.shares.proceeds, "a valuation that is not growing: no discount");
	const off = { ...config, corp: { ...settings, shareSales: { ...settings.shareSales, weighGrowth: false } } };
	snap.corp.valuation = 1.3e12;
	const plain = planCorp(snap, memory, off, 1e9 + 6 * hour);
	close(plain.shares.cash, plain.shares.proceeds, "kill switch: counted at the sale value");
	assert.equal(shareKeep(round3({}), settings, freshMemory(), 1e9), 1, "not public: nothing to discount");
});

test("shares: a public corporation posts what all but one of the player's shares would raise; 0 on cooldown; kill switch", () => {
	const snap = publicCorp();
	Object.assign(snap.corp, { sharePrice: 600, shareSaleCooldown: 0 });
	const plan = planCorp(/** @type {any} */ (snap), null, config, 1e6);
	const expected = shareSaleProceeds(0.1e9 - 1, snap.corp).proceeds;
	assert.ok(plan.shares, "posted once public");
	close(plan.shares.cash, expected, "the game's sale formula for all but one share");
	assert.equal(plan.shares.sellable, 0.1e9 - 1);
	assert.ok(plan.lines.some((line) => /^shares: you own 6\.7%, \$.* if sold now/.test(line)), "the status says what they're worth");
	snap.corp.shareSaleCooldown = 9000; // game cycles: 30 min
	const cooling = /** @type {any} */ (shareCash(snap, 1e6));
	assert.equal(cooling.cash, 0, "can't be sold during the cooldown, so nothing to count");
	assert.equal(cooling.cooldownSeconds, 1800);
	const off = { ...config, corp: { ...settings, shareSales: { enabled: false } } };
	snap.corp.shareSaleCooldown = 0;
	assert.equal(planCorp(/** @type {any} */ (snap), null, off, 1e6).shares, null, "kill switch: nothing posted");
	assert.equal(shareCash(round3({}), 1e6), null, "not public: no shares to sell");
});

test("sell-shares worker: sells the fewest shares that raise the sum; nothing during the cooldown or before going public", async () => {
	const run = async (info, arg) => {
		const sold = [];
		const ns = fakeNs({ overrides: { args: [arg], format: { number: (v) => String(v) }, corporation: { getCorporation: () => info, sellShares: (n) => { sold.push(n); } } } });
		await sellSharesMain(/** @type {any} */ (ns));
		return sold;
	};
	const corp = { public: true, shareSaleCooldown: 0, sharePrice: 700, valuation: 1e12, numShares: 0.1e9, totalShares: 1.5e9 };
	assert.deepEqual(await run(corp, "5e9"), [sharesForCash(5e9, corp).shares], "the formula's count");
	assert.deepEqual(await run(corp, "all"), [0.1e9 - 1], "all but one");
	const files = {};
	const ns = fakeNs({ files, overrides: { args: ["all"], format: { number: (v) => String(v) }, corporation: { getCorporation: () => corp, sellShares: () => {} } } });
	await sellSharesMain(/** @type {any} */ (ns));
	const recorded = JSON.parse(ns.files["data/corp-share-sales.json"]);
	assert.equal(recorded.length, 1, "the sale is recorded for the status line");
	assert.ok(Math.abs(recorded[0].ownedBefore - 0.1e9 / 1.5e9) < 1e-12 && recorded[0].ownedAfter < 1e-6, "the owned share before and after");
	await sellSharesMain(/** @type {any} */ (ns));
	assert.equal(JSON.parse(ns.files["data/corp-share-sales.json"]).length, 2, "later sales are appended");
	assert.deepEqual(await run({ ...corp, shareSaleCooldown: 100 }, "5e9"), [], "cooldown: no sale");
	assert.deepEqual(await run({ ...corp, public: false }, "5e9"), [], "private: no sale");
	assert.deepEqual(await run(corp, "nonsense"), [], "no sum: no sale");
});

test("readShareCash trusts the corporation's posting for 5 minutes and only a positive amount", () => {
	const at = (posting) => readShareCash(/** @type {any} */ (fakeNs({ ports: { 48: posting } })), 1e9);
	assert.equal(at({ lines: [], shares: { time: 1e9 - 60_000, cash: 5e9 } }), 5e9, "fresh");
	assert.equal(at({ lines: [], shares: { time: 1e9 - 6 * 60_000, cash: 5e9 } }), 0, "over 5 minutes old");
	assert.equal(at({ lines: [] }), 0, "not public: no shares field");
	assert.equal(readShareCash(/** @type {any} */ (fakeNs()), 1e9), 0, "nothing posted");
});

test("internsPay: interns once tea and parties cost INTERNS_ON x their lost work, out again below INTERNS_OFF x", () => {
	assert.equal(internsPay(100, 100, false), false, "equal costs: not worth switching on");
	assert.equal(internsPay(130, 100, false), true, "tea and parties clearly dearer: interns");
	assert.equal(internsPay(100, 100, true), true, "already on at equal costs: stays on");
	assert.equal(internsPay(70, 100, true), false, "interns clearly dearer: back to tea");
	assert.equal(internsPay(0, 0, false), false, "nothing to save: no interns");
});

test("interns: an office of 9+ puts the share that holds energy and morale on Intern when that costs less than its tea and parties", () => {
	const jobsIn = (snap, cfg = config) => Object.fromEntries(planCorp(/** @type {any} */ (snap), null, cfg, 1e6).calls
		.filter((call) => call[0] === "corporation.setJobAssignment" && call[1] === "Chemical" && call[2] === "Aevum" && call[4] > 0).map((call) => [call[3], call[4]]));
	const withOffice = (size, { revenue = 0, funds = 50e9, interns = 0, losing = false } = {}) => {
		const snap = round3({ funds });
		Object.assign(snap.corp, { revenue, expenses: 0 });
		const chem = snap.divisions.Chemical;
		chem.offices.Aevum = OFFICE(size, { Operations: size - interns, ...(interns ? { Intern: interns } : {}) });
		if (losing) Object.assign(chem, { lastCycleRevenue: 1, lastCycleExpenses: 2 });
		return snap;
	};
	assert.equal(jobsIn(withOffice(18)).Intern, 2, "no profit: 18 people, 2 interns (1/9 brings perfMult to 1)");
	close(officePerfMult(18, 2), 1, "which holds energy and morale");
	assert.equal(jobsIn(withOffice(18, { funds: -1e9, losing: true })).Intern, 3, "negative funds and losing: 1/6, to cover the 0.001 penalty");
	close(officePerfMult(18, 3, true), 1, "which holds them then");
	assert.equal(jobsIn(withOffice(8)).Intern, undefined, "under 9 energy and morale grow by themselves");
	assert.equal(jobsIn(withOffice(18), { corp: { ...settings, interns: false } }).Intern, undefined, "kill switch");
	// A worker worth far more than the tea and parties it saves: no interns.
	assert.equal(jobsIn(withOffice(18, { revenue: 1e12 })).Intern, undefined, "a very profitable corporation keeps everyone working");
	// Between the margins the office keeps what it has.
	const snap = withOffice(18);
	const value = workerValue(snap);
	assert.ok(value === 0, "no profit: a worker's share is 0");
	const upkeep = officeUpkeep({ numEmployees: 18, maxEnergy: 100, maxMorale: 100 }, officePerfMult(18), 500e3, settings.keepUpWithin);
	const people = Object.values(snap.divisions).reduce((sum, division) => sum + Object.values(division.offices).reduce((n, office) => n + office.numEmployees, 0), 0);
	const between = (upkeep / 2) * people / 10; // revenue per second at which 2 interns cost exactly the upkeep
	assert.equal(jobsIn(withOffice(18, { revenue: between })).Intern, undefined, "equal costs, none yet: stays without");
	assert.equal(jobsIn(withOffice(18, { revenue: between, interns: 2 })).Intern, 2, "equal costs, already on: stays on");
});

test("regression: a public corporation whose tea and parties cost a quarter of its profit holds energy with interns and buys no tea", () => {
	// The first BitNode 3 run: tea and parties at about $76k per employee a cycle, a quarter of the profit. Interns at 1/9
	// cost less than that in lost work and keep perfMult at 1, so energy stays up with no tea.
	const offices = ["Chemical", "Tobacco"].flatMap((name) => SIM_CITIES.map((city) => `${name}|${city}`));
	const jobs = Object.fromEntries(offices.map((key) => [key, { Operations: 4, Engineer: 5, Business: 4, Management: 5 }]));
	const energy = Object.fromEntries(offices.map((key) => [key, 100]));
	let teas = 0;
	for (let pass = 0; pass < 300; pass++) {
		const snap = round3({ funds: 155e6, isPublic: true });
		Object.assign(snap.corp, { revenue: 6.5e6 + 5e6, expenses: 5e6, dividendRate: 0.9 });
		snap.offer = { funds: 0, shares: 0, round: 5 };
		snap.divisions.Tobacco.products = ["Tobacco-1"];
		snap.divisions.Tobacco.productData = { "Tobacco-1": { "Sector-12": { developmentProgress: 50, effectiveRating: 0, desiredSellPrice: "MP", desiredSellAmount: "MAX", stored: 0, productionAmount: 0, actualSellAmount: 0 } } };
		for (const key of offices) {
			const [name, city] = key.split("|");
			snap.divisions[name].offices[city] = { ...OFFICE(18, jobs[key]), avgEnergy: energy[key] };
		}
		const plan = planCorp(/** @type {any} */ (snap), null, config, 1e6 + pass * 10_000);
		for (const call of plan.calls) {
			const key = `${call[1]}|${call[2]}`;
			if (call[0] === "corporation.setJobAssignment" && jobs[key]) jobs[key][call[3]] = call[4];
			if (call[0] === "corporation.buyTea" && jobs[key]) teas++;
		}
		for (const key of offices) energy[key] = Math.min(100, energy[key] * officePerfMult(18, jobs[key].Intern ?? 0) - 0.001);
	}
	for (const key of offices) {
		assert.equal(jobs[key].Intern, 2, `${key}: a ninth on Intern`);
		assert.ok(energy[key] > 99, `${key}: energy held (${energy[key].toFixed(2)})`);
	}
	assert.ok(teas <= offices.length, `at most the first top-up of tea per office, not one every ten cycles (${teas})`);
});

test("parties are priced with the office's perfMult: 0.998 with no interns, 0.999 more lost while funds are negative and the division loses money", () => {
	const party = (funds, losing) => {
		const snap = round3({ funds });
		const chem = snap.divisions.Chemical;
		chem.offices.Aevum = { ...OFFICE(18, { Operations: 4, Engineer: 7, Business: 4, Management: 3 }), avgMorale: 90 };
		if (losing) Object.assign(chem, { lastCycleRevenue: 1, lastCycleExpenses: 2 });
		const plan = planCorp(/** @type {any} */ (snap), null, config, 1e6);
		const bought = plan.calls.find((call) => call[0] === "corporation.throwParty" && call[1] === "Chemical" && call[2] === "Aevum")?.[3];
		// With negative funds nothing is affordable: the party is a want, priced the same way.
		const wanted = plan.wants.find((want) => want.what === "a party in Chemical Aevum");
		return bought ?? (wanted ? wanted.cost / 18 : undefined);
	};
	assert.equal(party(50e9, false), Math.ceil(partyCostPerEmployee(90, 100, officePerfMult(18))), "no interns, funds positive");
	assert.equal(party(-1e9, true), Math.ceil(partyCostPerEmployee(90, 100, officePerfMult(18, 0, true))), "negative funds and a losing division");
	assert.equal(party(-1e9, false), Math.ceil(partyCostPerEmployee(90, 100, officePerfMult(18))), "negative funds alone: no penalty");
});

test("regression: a public corporation buys tea for every office (it saved for tea in one office for hours): tea once its +2 fits, dividends keep the upkeep", () => {
	// Twelve 18-person offices lose 0.2% energy and morale a cycle (no interns). Before the fix tea came every 0.5 drop (every
	// third cycle, four times the energy's price) and dividends kept 10% of profit, less than that upkeep: the last offices
	// in the order never got tea and the funds never rose above the reserve.
	const profitPerSecond = 10e6;
	const expenses = 5e6;
	const teaOnly = { corp: { ...settings, interns: false } }; // the tea and dividend rules on their own (interns tested below)
	const staff = { Operations: 4, Engineer: 4, Business: 3, Management: 4, "Research & Development": 3 };
	const offices = ["Chemical", "Tobacco"].flatMap((name) => SIM_CITIES.map((city) => `${name}|${city}`));
	const energy = Object.fromEntries(offices.map((key) => [key, 100]));
	const morale = Object.fromEntries(offices.map((key) => [key, 100]));
	const teas = Object.fromEntries(offices.map((key) => [key, 0]));
	const lowest = Object.fromEntries(offices.map((key) => [key, 100]));
	let funds = 155e6;
	let rate = 0.9;
	let memory = null;
	const passes = 400;
	const build = () => {
		const snap = round3({ funds, isPublic: true });
		Object.assign(snap.corp, { revenue: profitPerSecond + expenses, expenses, dividendRate: rate, valuation: 12e9 });
		snap.offer = { funds: 0, shares: 0, round: 5 };
		const tob = snap.divisions.Tobacco;
		tob.products = ["Tobacco-1"];
		tob.productData = { "Tobacco-1": { "Sector-12": { developmentProgress: 50, effectiveRating: 0, desiredSellPrice: "MP", desiredSellAmount: "MAX", stored: 0, productionAmount: 0, actualSellAmount: 0 } } };
		for (const key of offices) {
			const [name, city] = key.split("|");
			snap.divisions[name].offices[city] = { ...OFFICE(18, staff), avgEnergy: energy[key], avgMorale: morale[key] };
		}
		return snap;
	};
	for (let pass = 0; pass < passes; pass++) {
		const snap = build();
		const plan = planCorp(/** @type {any} */ (snap), memory, teaOnly, 1e6 + pass * 10_000);
		memory = plan.memory;
		const tea = new Set(plan.calls.filter((call) => call[0] === "corporation.buyTea").map((call) => `${call[1]}|${call[2]}`));
		const party = new Map(plan.calls.filter((call) => call[0] === "corporation.throwParty").map((call) => [`${call[1]}|${call[2]}`, call[3]]));
		rate = plan.calls.findLast((call) => call[0] === "corporation.issueDividends")?.[1] ?? rate;
		// The next START: the game's energy and morale step (OfficeSpace.process, perfMult 0.998), then the cycle's profit.
		for (const key of offices) {
			if (tea.has(key)) teas[key]++;
			energy[key] = Math.min(100, energy[key] * officePerfMult(18) + (tea.has(key) ? TEA_ENERGY : 0));
			const x = party.get(key) ?? 0;
			morale[key] = Math.min(100, (morale[key] * officePerfMult(18) + x / 1e6) * (1 + x / 1e7));
			if (pass >= passes / 2) lowest[key] = Math.min(lowest[key], energy[key]);
		}
		funds += profitPerSecond * 10 * (1 - rate) - plan.spent;
	}
	for (const key of offices) {
		assert.ok(lowest[key] >= 100 - TEA_ENERGY - 1, `${key}: tea keeps its energy up (lowest ${lowest[key].toFixed(2)})`);
		assert.ok(teas[key] <= passes / 8, `${key}: tea about every ten cycles (0.2 a cycle against +2), not every third (${teas[key]} in ${passes})`);
	}
	const last = planCorp(/** @type {any} */ (build()), memory, teaOnly, 1e6 + passes * 10_000);
	const upkeepPerCycle = last.upkeep;
	assert.ok(upkeepPerCycle > 0.1 * profitPerSecond * 10, "the case that broke: upkeep above the 10% that 90% dividends kept");
	assert.ok((1 - rate) * profitPerSecond * 10 >= upkeepPerCycle * 0.9, `dividends keep the upkeep: rate ${rate}, upkeep ${upkeepPerCycle}`);
	assert.ok(funds >= 150e6, "never below the reserve for long");
	assert.ok(last.lines.some((line) => /^public: dividends .*tea and parties \$/.test(line)), "the status shows what tea and parties cost");
});

test("bribes: once the valuation passes the game's threshold, for joined factions short of their goal", () => {
	const make = (valuation) => {
		const snap = round3({ funds: 2e12 });
		snap.corp.valuation = valuation;
		Object.assign(snap, { goals: { Alpha: { rep: 1e6 }, Beta: { rep: 10 }, Gamma: { rep: 1e6 } }, factionRep: { Alpha: 0, Beta: 100, Gamma: 0 }, factions: ["Alpha", "Beta"] });
		return snap;
	};
	const bribes = (plan) => plan.calls.filter((call) => call[0] === "corporation.bribe").map((call) => call[1]);
	assert.deepEqual(bribes(planCorp(/** @type {any} */ (make(1e15)), null, config, 1e6)), ["Alpha"], "Beta has its rep, Gamma isn't joined");
	assert.deepEqual(bribes(planCorp(/** @type {any} */ (make(1e13)), null, config, 1e6)), [], "below the bribe threshold");
});

test("research from round 3: Market-TA.I only together with II, and product-only research never for a material division", () => {
	const snap = round3();
	snap.divisions.Tobacco.researchPoints = 2e5; // the pair (70k) within Market-TA's share of the points
	snap.divisions.Tobacco.researched = { "Hi-Tech R&D Laboratory": true };
	snap.divisions.Agriculture.researchPoints = 1e5;
	snap.divisions.Agriculture.researched = { "Hi-Tech R&D Laboratory": true };
	const plan = planCorp(/** @type {any} */ (snap), null, config, 1e6);
	const of = (name) => plan.calls.filter((call) => call[0] === "corporation.research" && call[1] === name).map((call) => call[2]);
	const tobacco = of("Tobacco");
	assert.ok(tobacco.includes("Market-TA.I") && tobacco.indexOf("Market-TA.II") === tobacco.indexOf("Market-TA.I") + 1, "the pair together");
	assert.ok(!of("Agriculture").some((name) => /^Market-TA|^uPgrade/.test(name)), "Market-TA and uPgrade are for products");
	const poor = round3();
	poor.divisions.Tobacco.researchPoints = 60e3; // TA.I (20k) alone would fit its share (30k), the pair (70k) doesn't
	poor.divisions.Tobacco.researched = { "Hi-Tech R&D Laboratory": true };
	const none = planCorp(/** @type {any} */ (poor), null, config, 1e6).calls.filter((call) => call[0] === "corporation.research" && /^Market/.test(call[2]));
	assert.deepEqual(none, [], "not one without the other");
});

test("product division jobs: the main office spreads over the four production jobs; the others keep one each and the rest research", () => {
	const snap = round3();
	for (const office of Object.values(snap.divisions.Tobacco.offices)) Object.assign(office, { size: 9, numEmployees: 9, employeeJobs: { Unassigned: 9 } });
	// Interns off: with no profit they would take a ninth of each office (tested below).
	const plan = planCorp(/** @type {any} */ (snap), null, { corp: { ...settings, interns: false } }, 1e6);
	const jobs = (city) => Object.fromEntries(plan.calls.filter((call) => call[0] === "corporation.setJobAssignment" && call[1] === "Tobacco" && call[2] === city && call[4] > 0).map((call) => [call[3], call[4]]));
	assert.deepEqual(jobs(settings.mainCity), distribute(9, { Operations: 1, Engineer: 1, Business: 1, Management: 1 }));
	assert.deepEqual(jobs("Aevum"), { Operations: 1, Engineer: 1, Business: 1, Management: 1, "Research & Development": 5 });
});

test("going public: after the fourth round with no new shares, unless corp.ipo is off", () => {
	const after = () => { const snap = round3(); snap.offer = { funds: 0, shares: 0, round: 5 }; return snap; };
	assert.deepEqual(planCorp(/** @type {any} */ (after()), null, config, 1e6).calls.filter((call) => call[0] === "corporation.goPublic"), [["corporation.goPublic", 0]]);
	assert.ok(!names(planCorp(/** @type {any} */ (after()), null, { corp: { ...settings, ipo: false } }, 1e6)).includes("goPublic"));
	assert.ok(!names(planCorp(/** @type {any} */ (round3()), null, config, 1e6)).includes("goPublic"), "not while an offer is open");
});

test("choice: the corp defaults: on, accepting offers and going public, the in-game guide's research targets (55; 700 and 390)", () => {
	assert.equal(settings.enabled, true);
	assert.equal(settings.acceptOffers, true);
	assert.equal(settings.ipo, true);
	assert.deepEqual([settings.rounds[1].rp.materials, settings.rounds[2].rp.materials, settings.rounds[2].rp.support], [55, 700, 390]);
	assert.deepEqual(settings.industries, { materials: "Agriculture", support: "Chemical", product: "Tobacco", dummy: "Restaurant" });
	assert.equal(CITIES.length, 6);
});

// --- corp-manager.js reading the other managers' posts (faction goals, share sales, its own summary) ---
import { repCalls, readGoals, readSales, restoreMemory } from "/corp/corp-manager.js";

test("bribes read faction rep only once the valuation allows them, the goals are fresh, and the Singularity API costs 1x or 4x RAM", () => {
	const threshold = 100e12;
	const goals = { CyberSec: { rep: 1 }, NiteSec: { rep: 2 } };
	const ns = (posted) => fakeNs({ ports: { 23: posted }, overrides: { corporation: { getConstants: () => ({ bribeThreshold: threshold }) } } });
	const fresh = () => ({ time: Date.now(), goals });
	const info = (level, node = 3) => ({ currentNode: node, ownedSF: new Map(level ? [[4, level]] : []) });
	const settings = { bribes: { enabled: true } };
	const snap = (valuation) => ({ corp: { valuation } });
	assert.deepEqual(repCalls(ns(fresh()), settings, snap(threshold), info(3)), [["singularity.getFactionRep", "CyberSec"], ["singularity.getFactionRep", "NiteSec"]]);
	assert.deepEqual(repCalls(ns(fresh()), settings, snap(threshold), info(2)).length, 2, "SF4.2 is 4x: still affordable");
	assert.deepEqual(repCalls(ns(fresh()), settings, snap(threshold), info(1)), [], "SF4.1 is 16x RAM: too dear for a one-off read");
	assert.deepEqual(repCalls(ns(fresh()), settings, snap(threshold), info(0)), [], "no Singularity API at all");
	assert.deepEqual(repCalls(ns(fresh()), settings, snap(threshold - 1), info(3)), [], "under the bribe threshold nothing is read");
	assert.deepEqual(repCalls(ns(fresh()), { bribes: { enabled: false } }, snap(threshold), info(3)), [], "the kill switch");
	assert.deepEqual(repCalls(ns({ time: Date.now() - 2 * 3600_000, goals }), settings, snap(threshold), info(3)), [], "goals older than an hour are not trusted");
	assert.deepEqual(repCalls(ns(null), settings, snap(threshold), info(3)), [], "no goals posted");
});

test("goals, share sales and the saved summary are each read defensively: missing or broken data means none, never a crash", () => {
	const blank = fakeNs();
	assert.equal(readGoals(blank), null);
	assert.deepEqual(readSales(blank), []);
	assert.equal(restoreMemory(blank), null);
	const broken = fakeNs({ files: { "data/corp-share-sales.json": "{oops" }, ports: { 23: "{oops", 48: "{oops" } });
	assert.equal(readGoals(broken), null);
	assert.deepEqual(readSales(broken), []);
	assert.equal(restoreMemory(broken), null);
	const notList = fakeNs({ files: { "data/corp-share-sales.json": JSON.stringify({ not: "a list" }) } });
	assert.deepEqual(readSales(notList), [], "a record that is not a list is ignored");
	const good = fakeNs({ files: { "data/corp-share-sales.json": JSON.stringify([{ t: 1 }]) }, ports: { 48: { memory: { roundStart: 5 } } } });
	assert.deepEqual(readSales(good), [{ t: 1 }]);
	assert.equal(restoreMemory(good).roundStart, 5, "the planner's memory survives a restart");
});
