// utils/ram-reserve.js: room held free on other servers for a script waiting to start. startup.js and start-helper.js
// post reservations, ram-pool.js leaves them out of what the batcher may fill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { RESERVE_PORT, readReservations, reservedByHost, reserveRoom, releaseRoom } from "/utils/ram-reserve.js";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

/** Runs fn with Date.now fixed at NOW. */
function at(fn) {
	const real = Date.now;
	Date.now = () => NOW;
	try { return fn(); } finally { Date.now = real; }
}

function servers(spec, reservations) {
	return fakeNs({
		ports: reservations ? { [RESERVE_PORT]: reservations } : {},
		overrides: {
			getServerMaxRam: (host) => spec[host]?.max ?? 0,
			getServerUsedRam: (host) => spec[host]?.used ?? 0,
		},
	});
}

test("an empty port, unreadable text or a JSON null are no reservations, not a crash", () => {
	at(() => {
		assert.deepEqual(readReservations(servers({})), {});
		assert.deepEqual(readReservations(fakeNs({ ports: { [RESERVE_PORT]: "not json" } })), {});
		assert.deepEqual(readReservations(fakeNs({ ports: { [RESERVE_PORT]: "null" } })), {});
	});
});

test("a reservation not posted again within 5 minutes is dropped: its script gave up or crashed", () => {
	const ns = servers({}, {
		fresh: { host: "a", ram: 8, time: NOW - 4 * MINUTE },
		stale: { host: "a", ram: 8, time: NOW - 5 * MINUTE },
		old: { host: "b", ram: 8, time: NOW - 60 * MINUTE },
	});
	assert.deepEqual(Object.keys(at(() => readReservations(ns))), ["fresh"]);
});

test("reservedByHost adds up the live reservations on each host and leaves out stale ones", () => {
	const ns = servers({}, {
		one: { host: "a", ram: 8, time: NOW },
		two: { host: "a", ram: 16, time: NOW },
		three: { host: "b", ram: 4, time: NOW },
		gone: { host: "b", ram: 100, time: NOW - 10 * MINUTE },
	});
	assert.deepEqual(at(() => reservedByHost(ns)), { a: 24, b: 4 });
});

test("reserveRoom never reserves home and picks the big-enough server with the most free RAM, so the room frees soonest", () => {
	const ns = servers({ home: { max: 1024, used: 0 }, small: { max: 8, used: 0 }, busy: { max: 64, used: 60 }, quiet: { max: 32, used: 4 } });
	const host = at(() => reserveRoom(ns, "helper", 16, ["home", "small", "busy", "quiet"]));
	assert.equal(host, "quiet", "home is the caller's own RAM; small can never fit 16GB; quiet has 28GB free against busy's 4GB");
	assert.deepEqual(ns.portJson(RESERVE_PORT), { helper: { host: "quiet", ram: 16, time: NOW } });
});

test("reserveRoom keeps the server it already holds while it still fits, even if another now has more free RAM", () => {
	const ns = servers({ a: { max: 64, used: 60 }, b: { max: 64, used: 0 } }, { helper: { host: "a", ram: 16, time: NOW - MINUTE } });
	assert.equal(at(() => reserveRoom(ns, "helper", 16, ["a", "b"])), "a", "moving would throw away the room already draining on a");
	assert.equal(ns.portJson(RESERVE_PORT).helper.time, NOW, "asking again keeps the reservation alive");
});

test("other scripts' reservations shrink a server's room; the caller's own reservation does not count against it", () => {
	const spec = { a: { max: 64, used: 0 }, b: { max: 32, used: 30 } };
	// a has 64 - 40 = 24GB not held by others, so 30GB only fits on b
	let ns = servers(spec, { other: { host: "a", ram: 40, time: NOW } });
	assert.equal(at(() => reserveRoom(ns, "helper", 30, ["a", "b"])), "b");
	// the caller's own 30GB already on a 40GB server must not be counted as someone else's (40 - 30 would not fit 30)
	ns = servers({ ...spec, a: { max: 40, used: 0 } }, { helper: { host: "a", ram: 30, time: NOW } });
	assert.equal(at(() => reserveRoom(ns, "helper", 30, ["a", "b"])), "a");
});

test("when no server is big enough, reserveRoom returns null and drops the caller's old reservation", () => {
	const ns = servers({ a: { max: 16, used: 0 } }, { helper: { host: "a", ram: 8, time: NOW }, other: { host: "a", ram: 4, time: NOW } });
	assert.equal(at(() => reserveRoom(ns, "helper", 32, ["a", "home"])), null);
	assert.deepEqual(Object.keys(ns.portJson(RESERVE_PORT)), ["other"], "a stale hold would starve the batcher for nothing");
});

test("releaseRoom drops only the caller's reservation and leaves the port alone when it holds none", () => {
	const ns = servers({}, { helper: { host: "a", ram: 8, time: NOW }, other: { host: "b", ram: 4, time: NOW } });
	at(() => releaseRoom(ns, "helper"));
	assert.deepEqual(Object.keys(ns.portJson(RESERVE_PORT)), ["other"]);
	const writes = ns.called("writePort").length;
	at(() => releaseRoom(ns, "nobody"));
	assert.equal(ns.called("writePort").length, writes, "nothing to drop, nothing written");
});
