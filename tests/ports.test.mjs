// utils/ports.js (reading another script's post safely) and utils/stock-value.js (the stock positions the buyers count as cash).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { peekJson, peekFresh } from "/utils/ports.js";
import { postedStockValue } from "/utils/stock-value.js";

test("peekJson: an object posted as JSON text or as an object comes back; nothing, garbage or a bare number is null", () => {
	assert.deepEqual(peekJson(fakeNs({ ports: { 5: { a: 1 } } }), 5), { a: 1 }, "written as an object, stored as JSON text by the fake");
	const live = fakeNs();
	live.peek = () => ({ b: 2 });
	assert.deepEqual(peekJson(live, 5), { b: 2 }, "the game's peek hands back an object as written");
	assert.equal(peekJson(fakeNs(), 5), null, "empty port: NULL PORT DATA");
	assert.equal(peekJson(fakeNs({ ports: { 5: "{broken" } }), 5), null);
	assert.equal(peekJson(fakeNs({ ports: { 5: "42" } }), 5), null, "only objects and arrays count");
	assert.deepEqual(peekJson(fakeNs({ ports: { 5: [1, 2] } }), 5), [1, 2]);
});

test("peekFresh: a post with a recent `time`, else null (a post with no time is old)", () => {
	const now = 1_000_000;
	const at = (time) => fakeNs({ ports: { 5: { time, x: 1 } } });
	assert.deepEqual(peekFresh(at(now - 10), 5, 60, now), { time: now - 10, x: 1 });
	assert.equal(peekFresh(at(now - 60), 5, 60, now), null, "exactly as old as the limit is too old");
	assert.equal(peekFresh(fakeNs({ ports: { 5: { x: 1 } } }), 5, 60, now), null);
	assert.equal(peekFresh(fakeNs(), 5, 60, now), null);
});

test("postedStockValue counts the trader's positions while its post is under five minutes old, else 0 (the buyers then count no stock cash)", () => {
	const real = Date.now;
	Date.now = () => 10_000_000;
	try {
		const post = (time, value) => fakeNs({ ports: { 26: { time, value } } });
		assert.equal(postedStockValue(post(10_000_000 - 60_000, 5e9)), 5e9);
		assert.equal(postedStockValue(post(10_000_000 - 6 * 60_000, 5e9)), 0, "stale: the trader stopped or sold out");
		assert.equal(postedStockValue(post(10_000_000, 0)), 0, "nothing held");
		assert.equal(postedStockValue(fakeNs()), 0, "no trader running");
		assert.equal(postedStockValue(fakeNs({ ports: { 26: "{broken" } })), 0);
	} finally {
		Date.now = real;
	}
});
