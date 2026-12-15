// corp/corp-manager.js: which servers the call workers may start on (found with `npm run mutate -- corp/corp-manager.js`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { largestFree } from "/corp/corp-manager.js";

/** home plus servers: name -> { ram, used, root }, all one hop from home. */
function network(servers) {
	return fakeNs({ overrides: {
		scan: (host) => (host === "home" ? Object.keys(servers).filter((name) => name !== "home") : ["home"]),
		hasRootAccess: (host) => servers[host].root,
		getServerMaxRam: (host) => servers[host].ram,
		getServerUsedRam: (host) => servers[host].used,
	} });
}

test("largestFree is the most free RAM on any rooted server, home included, and ignores servers without root", () => {
	const ns = network({
		home: { ram: 64, used: 14, root: true },
		big: { ram: 512, used: 12, root: true },
		locked: { ram: 4096, used: 0, root: false },
		small: { ram: 8, used: 0, root: true },
	});
	assert.equal(largestFree(ns), 500, "a rooted server with more free RAM than home wins; the unrooted 4096GB one does not count");
	const homeOnly = network({ home: { ram: 64, used: 14, root: true }, locked: { ram: 4096, used: 0, root: false } });
	assert.equal(largestFree(homeOnly), 50, "home counts without a root check");
});
