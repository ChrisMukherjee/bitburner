// Guards that keep the docs in line with the code, so a change that skips the docs fails `npm test`:
// the tests README lists every test file, the ports tables list exactly the ports the scripts use, the config keys
// and defaults the docs name exist in config.js, and every Requires tag in a folder README is in the root legend.
// (RAM figures can't be checked here: that needs the game's source, see docs/testing.md "RAM figures".)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./support/game-path.mjs";
import { DEFAULTS } from "/config.js";

const SKIP = new Set(["node_modules", "archive", ".git", "data", ".vscode"]);
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

/** Every file under the repo with one of these extensions (repo-relative, forward slashes), skipping SKIP folders and, with `skipTests`, tests/. */
function files(extensions, { skipTests = false } = {}, dir = ROOT) {
	const found = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (SKIP.has(entry.name) || (skipTests && entry.name === "tests" && dir === ROOT)) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) found.push(...files(extensions, { skipTests }, full));
		else if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(path.relative(ROOT, full).split(path.sep).join("/"));
	}
	return found;
}

/** The text of `file` from the first line matching `start` up to (not including) the next line matching `end`. */
function section(file, start, end) {
	const lines = read(file).split("\n");
	const from = lines.findIndex((line) => start.test(line));
	assert.ok(from >= 0, `${file} has a section starting ${start}`);
	let to = lines.findIndex((line, index) => index > from && end.test(line));
	if (to < 0) to = lines.length;
	return lines.slice(from + 1, to).join("\n");
}

// ---- tests README ----

test("tests/README.md lists every test file, and only files that exist", () => {
	const onDisk = fs.readdirSync(path.join(ROOT, "tests")).filter((name) => name.endsWith(".test.mjs"));
	const readme = read("tests/README.md");
	const listed = new Set([...readme.matchAll(/\[`([\w.-]+\.test\.mjs)`\]/g)].map(([, name]) => name));
	assert.ok(onDisk.length > 20, "found the test files");
	assert.deepEqual(onDisk.filter((name) => !listed.has(name)), [], "test files missing from the tests/README.md table (add a row)");
	assert.deepEqual([...listed].filter((name) => !onDisk.includes(name)), [], "tests/README.md rows for test files that don't exist (renamed or removed)");
});

// ---- ports ----

/** Ports the scripts use: `const X_PORT = 50`-style constants and literal ports in port calls. @returns {Map<number, string[]>} port to the files using it */
function portsInCode() {
	const used = new Map();
	const add = (port, file) => used.set(port, [...(used.get(port) ?? []), file]);
	for (const file of files([".js"], { skipTests: true })) {
		const code = read(file).replace(/^\s*\/\/.*$/gm, "");
		for (const [, port] of code.matchAll(/\b[A-Z][A-Z_]*PORT\s*=\s*(\d+)\b/g)) add(Number(port), file);
		for (const [, port] of code.matchAll(/\.(?:peek|readPort|writePort|tryWritePort|clearPort|getPortHandle|nextPortWrite)\(\s*(\d+)\s*[,)]/g)) add(Number(port), file);
	}
	return used;
}

/** The port numbers a docs text names: a leading table cell (`| 20 |`) or a number followed by its description (`20 darknet,`). */
function portsInDoc(text) {
	const ports = new Set();
	for (const [, port] of text.matchAll(/^\| (\d{2}) \|/gm)) ports.add(Number(port));
	for (const [, port] of text.matchAll(/(?<![\w.$#-])(\d{2})(?= [A-Za-z])/g)) if (Number(port) >= 20) ports.add(Number(port));
	return ports;
}

const used = portsInCode();
const readmePorts = portsInDoc(section("README.md", /^## Ports/, /^## /));
const netscriptPorts = portsInDoc(section("docs/NETSCRIPT.md", /^- \*\*Ports\*\*/, /^- \*\*/));

test("ports: every port a script uses is in the README ports table and in docs/NETSCRIPT.md", () => {
	assert.ok(used.size >= 25, "found the ports used in code");
	const missing = (documented) => [...used].filter(([port]) => !documented.has(port)).map(([port, scripts]) => `${port} (${[...new Set(scripts)].join(", ")})`);
	assert.deepEqual(missing(readmePorts), [], "used in code, not in the README ports table: add a row");
	assert.deepEqual(missing(netscriptPorts), [], "used in code, not in docs/NETSCRIPT.md's port list: add it");
});

test("ports: the README table and docs/NETSCRIPT.md list the same ports, and each is used by a script", () => {
	const sorted = (set) => [...set].sort((a, b) => a - b);
	assert.deepEqual(sorted(readmePorts), sorted(netscriptPorts), "the two port lists must match");
	assert.deepEqual(sorted(readmePorts).filter((port) => !used.has(port)), [], "documented ports no script uses (a removed or renamed port)");
});

// ---- config keys named in the docs ----

const TOP_KEYS = new Set(Object.keys(DEFAULTS));
const docs = files([".md"], { skipTests: true });

/** The value at a dotted path in DEFAULTS, or undefined; `found` says whether the path exists (a key can hold undefined). */
function lookup(pathParts) {
	let value = DEFAULTS;
	for (const part of pathParts) {
		if (value === null || typeof value !== "object" || Array.isArray(value) || !(part in value)) return { found: false };
		value = value[part];
	}
	return { found: true, value };
}

/** Whether `a.b` is a Netscript call or a file name rather than a config path (`gang.createGang`, `status.js`). */
const NS_DEFINITIONS = read("NetscriptDefinitions.d.ts");
const isNotConfig = (parts) => /^(js|mjs|md|json|ts|txt)$/.test(parts[parts.length - 1]) || new RegExp(`\\b${parts[parts.length - 1]}\\??\\s*[(:]`).test(NS_DEFINITIONS);

// Runtime-only fields loadConfig adds to the merged config (they are in no layer of config.js).
const RUNTIME_KEYS = new Set(["augments.incomeFactors", "bitnode", "routeAdjusted"]);

test("docs only name config settings that exist in config.js DEFAULTS", () => {
	const unknown = [];
	for (const file of docs) {
		read(file).split("\n").forEach((line, index) => {
			for (const [, token] of line.matchAll(/`([A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+)`/g)) {
				const parts = token.split(".");
				if (!TOP_KEYS.has(parts[0]) || RUNTIME_KEYS.has(token) || isNotConfig(parts)) continue;
				if (!lookup(parts).found) unknown.push(`${file}:${index + 1} \`${token}\``);
			}
		});
	}
	assert.deepEqual(unknown, [], "settings named in the docs that config.js no longer has (renamed or removed): fix the doc");
});

test("docs that say a setting's default match config.js", () => {
	// "`path` (default on)" / "(default `true`)" / "(default 5)": checked against DEFAULTS.
	const wrong = [];
	let checked = 0;
	for (const file of docs) {
		read(file).split("\n").forEach((line, index) => {
			for (const [, token, claim] of line.matchAll(/`([A-Za-z][\w]*(?:\.[A-Za-z][\w]*)*)`\*{0,2}\s*\(default:? `?(on|off|true|false|-?[\d_.]+)`?\)/g)) {
				const found = lookup(token.split("."));
				if (!found.found) continue; // the previous test names an unknown key
				const expected = { on: true, off: false, true: true, false: false }[claim] ?? Number(claim.replaceAll("_", ""));
				checked++;
				if (found.value !== expected) wrong.push(`${file}:${index + 1} \`${token}\` says default ${claim}, config.js has ${JSON.stringify(found.value)}`);
			}
		});
	}
	assert.ok(checked >= 3, "found the documented defaults");
	assert.deepEqual(wrong, []);
});

test("every top-level setting in DEFAULTS is named in the docs somewhere", () => {
	const text = docs.map(read).join("\n");
	const unnamed = [...TOP_KEYS].filter((key) => !new RegExp(`\\b${key}\\b`).test(text));
	assert.deepEqual(unnamed, [], "settings no README or docs/ note mentions: describe them in the note for their area");
});

// ---- Requires tags ----

/** The tags the root README's Requirements legend defines (first table column, backticked). */
function legendTags() {
	const table = section("README.md", /^## Requirements/, /^## /);
	const tags = new Set(["none"]);
	for (const [, cell] of table.matchAll(/^\| ((?:`[^`]+`,? ?)+) \|/gm)) for (const [, tag] of cell.matchAll(/`([^`]+)`/g)) tags.add(tag);
	return tags;
}

test("every Requires tag in a folder README is defined in the root README's Requirements legend", () => {
	const legend = legendTags();
	assert.ok(legend.has("SF4") && legend.has("SF9"), "found the legend, with the Hacknet Servers tag");
	const unknown = [];
	let cells = 0;
	for (const file of files(["README.md"], { skipTests: true })) {
		if (file === "README.md") continue;
		let column = null;
		for (const line of read(file).split("\n")) {
			if (!line.startsWith("|")) { column = null; continue; }
			const row = line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
			if (row.includes("Requires")) { column = row.indexOf("Requires"); continue; }
			if (column === null || /^[-: ]+$/.test(row[0] ?? "")) continue;
			cells++;
			const value = (row[column] ?? "").replace(/\([^)]*\)/g, "");
			for (const part of value.split(/[,;]/)) {
				const tag = part.trim().replace(/^`|`$/g, "").split(/\s+/)[0];
				// A lowercase start is a note ("for bribes"), not a tag.
				if (tag && /^[A-Z0-9]/.test(tag) && !legend.has(tag)) unknown.push(`${file}: ${tag}`);
			}
		}
	}
	assert.ok(cells > 100, "found the Requires cells");
	assert.deepEqual([...new Set(unknown)], [], "tags missing from the root README legend (add a row there)");
});
