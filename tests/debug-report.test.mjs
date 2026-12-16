// tools/debug-report.js: the "running on home" section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { processLines } from "/tools/debug-report.js";

const weaken = (target, id) => ({ filename: "hack/workers/weaken.js", args: [target, id, 0], threads: 16 });

test("regression: a busy batcher's workers take one line per script, not one per copy", () => {
	const procs = [{ filename: "hack/batcher.js", args: [], threads: 1 }];
	for (let i = 0; i < 2000; i++) procs.push(weaken(i % 2 ? "the-hub" : "ecorp", 1794338310863 + i));
	procs.push({ filename: "hack/workers/grow.js", args: ["ecorp", 1, 0], threads: 722 });
	const lines = processLines(procs);
	assert.deepEqual(lines, [
		"hack/batcher.js  (x1)", // no arguments: two spaces, as before
		"hack/workers/weaken.js: 2000 running, 32000 threads (ecorp, the-hub)",
		"hack/workers/grow.js: 1 running, 722 threads (ecorp)",
	]);
	assert.equal(processLines(procs, true).length, 2002, "--full lists every copy");
});

test("processLines: many targets are cut to five", () => {
	const procs = ["a", "b", "c", "d", "e", "f", "g"].map((target, i) => weaken(target, i));
	assert.deepEqual(processLines(procs), ["hack/workers/weaken.js: 7 running, 112 threads (a, b, c, d, e, +2 more)"]);
});

test("regression: every port the scripts use is in the report (40-50 were missing, so the hacknet and corp posts never showed)", async () => {
	const { PORTS } = await import("/tools/debug-report.js");
	const fs = await import("node:fs");
	const { ROOT } = await import("./support/game-path.mjs");
	const readme = fs.readFileSync(`${ROOT}/README.md`, "utf8");
	const documented = new Set();
	for (const [, port, row] of readme.matchAll(/^\| (\d{2}) \|(.*)$/gm)) {
		documented.add(Number(port));
		for (const [, extra] of row.matchAll(/, (\d{2}) (?=[a-z])/g)) documented.add(Number(extra)); // "..., 41 a sleeve worker's results"
	}
	assert.ok(documented.has(41) && documented.has(49), "ports named inside a row are read too");
	documented.delete(37); // the pass log has its own section
	const missing = [...documented].filter((port) => !(port in PORTS)).sort((a, b) => a - b);
	assert.deepEqual(missing, [], "ports in the README's table that the report leaves out");
});
