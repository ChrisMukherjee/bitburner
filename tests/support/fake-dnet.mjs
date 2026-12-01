// A small darknet for darknet/dnet-manager.js and darknet/crawler.js `main`: servers with passwords, hints, neighbours, RAM
// (some of it blocked), files, sessions and a process table, one shared report port (20), and a clock that ns.sleep moves.
//
//   const world = darknetWorld({ servers: { darkweb: { password: "admin", hint: "the default", neighbours: ["alpha"] }, ... } });
//   await world.run(managerMain, "home", ["--once"]);         // runs main on home with these flags
//   await world.run(crawlerMain, "darkweb", [1, 0, 0], { sleeps: 20 }); // a crawler; stops after 20 sleeps
//
// What it copies from the game (bitburner-src v3.0.x, DarkNet/): authenticate answers 200 or 401 "Unauthorized" and logs the
// attempt on the server (heartbleed reads it, newest first); scp and exec onto a darknet server need a session there;
// exec refuses a script that is not on the server or does not fit its free RAM (with preventDuplicates, one already running
// with the same args); probe lists the caller's neighbours; memoryReallocation frees part of the blocked RAM.
// Script RAM is fixed per script (the figures in darknet/README.md), not computed.
import { fakeNs } from "./fake-ns.mjs";

export const NOW = 1_700_000_000_000;
export const SCRIPT_RAM = { "darknet/crawler.js": 11.15, "darknet/phish.js": 3.65, "darknet/migrate.js": 5.8, "darknet/stasis.js": 13.65 };
/** Thrown by ns.sleep once a run has used its sleeps, to end an endless main loop. */
export class StopRun extends Error {}

/**
 * @param {object} options
 * @param {Record<string, any>} options.servers name -> { password, model, hint, data, format, length, maxRam, blocked,
 *   neighbours, stationary, online, files, reply (code for every login, e.g. 503) }
 * @param {Record<string, string>} [options.homeFiles]
 * @param {boolean} [options.navigator] DarkscapeNavigator.exe on home (default true)
 */
export function darknetWorld({ servers = {}, homeFiles = {}, navigator = true } = {}) {
	const world = {
		now: NOW,
		servers: {},
		files: { home: { ...homeFiles } },
		procs: [],
		nextPid: 1,
		port: [],
		sessions: new Set(),
		logs: {},
		linked: [],
		stasisLimit: 2,
		money: 0,
		events: [], // every authenticate, scp, exec and kill, in order: { kind, host, ... }
		terminal: [],
		printed: [],
	};
	if (navigator) world.files.home["DarkscapeNavigator.exe"] = "";
	for (const [name, spec] of Object.entries(servers)) addServer(world, name, spec);

	world.addServer = (name, spec) => addServer(world, name, spec);
	world.running = (host, script) => world.procs.filter((proc) => proc.host === host && (!script || proc.filename === script));
	world.reports = () => world.port.map((text) => JSON.parse(text));
	world.start = (filename, host, args = [], threads = 1) => {
		const proc = { pid: world.nextPid++, filename, host, args, threads };
		world.procs.push(proc);
		return proc.pid;
	};
	/** Runs `main` as a script on `host` with `args` (flags for the manager), Date.now following the world's clock. */
	world.run = async (main, host, args = [], { sleeps = Infinity } = {}) => {
		const ns = nsFor(world, host, args, sleeps);
		const realNow = Date.now;
		Date.now = () => world.now;
		try {
			await main(ns);
		} catch (error) {
			if (!(error instanceof StopRun)) throw error;
		} finally {
			Date.now = realNow;
		}
		return ns;
	};
	return world;
}

function addServer(world, name, spec) {
	world.servers[name] = {
		password: "", model: "ZeroLogon", hint: "", data: "", format: "numeric", maxRam: 16, blocked: 0, neighbours: [],
		stationary: name === "darkweb", online: true, reply: null, ...spec,
	};
	world.servers[name].length ??= world.servers[name].password.length;
	world.files[name] = { ...(spec.files ?? {}) };
	world.logs[name] = [];
}

function usedRam(world, host) {
	return world.procs.filter((proc) => proc.host === host).reduce((sum, proc) => sum + (SCRIPT_RAM[proc.filename] ?? 2) * proc.threads, 0);
}

function server(world, host) {
	const found = world.servers[host];
	if (!found) throw new Error(`${host} doesn't exist`);
	return found;
}

function nsFor(world, self, args, sleeps) {
	const files = () => world.files[self];
	let slept = 0;
	const maxRam = (host) => (host === "home" ? 1024 : server(world, host).maxRam);
	const ns = fakeNs({
		overrides: {
			args,
			getHostname: () => self,
			flags: (schema) => Object.fromEntries(schema.map(([name, value]) => [name, args.includes(`--${name}`) ? true : value])),
			sleep: async (ms) => {
				if (++slept > sleeps) throw new StopRun();
				world.now += ms;
				return true;
			},
			getPortHandle: () => ({
				tryWrite: (data) => { world.port.push(String(data)); return true; },
				read: () => (world.port.length ? world.port.shift() : "NULL PORT DATA"),
				empty: () => world.port.length === 0,
			}),
			read: (file) => files()[file] ?? "",
			write: (file, data = "", mode = "a") => { files()[file] = mode === "w" ? String(data) : (files()[file] ?? "") + data; },
			fileExists: (file, host = self) => file in (world.files[host] ?? {}),
			ls: (host, match = "") => Object.keys(world.files[host] ?? {}).filter((file) => file.includes(match)),
			serverExists: (host) => host === "home" || host in world.servers,
			getServerMaxRam: maxRam,
			getServerUsedRam: (host) => usedRam(world, host) + (host === "home" ? 0 : server(world, host).blocked),
			getScriptRam: (script) => SCRIPT_RAM[script] ?? 2,
			getMoneySources: () => ({ sinceInstall: { darknet: world.money } }),
			ps: (host) => {
				if (host !== "home") server(world, host);
				return world.running(host).map((proc) => ({ pid: proc.pid, filename: proc.filename, args: proc.args, threads: proc.threads }));
			},
			kill: (pid) => {
				const at = world.procs.findIndex((proc) => proc.pid === pid);
				if (at < 0) return false;
				world.events.push({ kind: "kill", host: world.procs[at].host, script: world.procs[at].filename });
				world.procs.splice(at, 1);
				return true;
			},
			scp: (list, dest, source = self) => {
				const target = dest === "home" ? null : server(world, dest);
				if (target && (!target.online || !world.sessions.has(dest))) return false;
				for (const file of [list].flat()) if (file in world.files[source]) world.files[dest][file] = world.files[source][file];
				world.events.push({ kind: "scp", host: dest, files: [list].flat() });
				return true;
			},
			exec: (script, host, options = 1, ...scriptArgs) => {
				const threads = typeof options === "number" ? options : options.threads ?? 1;
				const noDuplicates = typeof options === "object" && options.preventDuplicates;
				if (host !== "home" && !(script in world.files[host])) return 0;
				if (noDuplicates && world.running(host, script).some((proc) => JSON.stringify(proc.args) === JSON.stringify(scriptArgs))) return 0;
				if (maxRam(host) - ns.getServerUsedRam(host) < (SCRIPT_RAM[script] ?? 2) * threads) return 0;
				world.events.push({ kind: "exec", host, script, threads, args: scriptArgs });
				return world.start(script, host, scriptArgs, threads);
			},
			spawn: (script, _options, ...scriptArgs) => {
				world.events.push({ kind: "spawn", host: self, script, args: scriptArgs });
				throw new StopRun(); // spawn ends the calling script
			},
			tprint: (line) => { world.terminal.push(String(line)); },
			print: (line) => { world.printed.push(String(line)); },
			toast: () => {},
			dnet: {
				probe: () => (self === "home" ? ["darkweb"] : server(world, self).neighbours.filter((host) => host in world.servers)),
				getServerDetails: (host) => {
					const s = server(world, host);
					return {
						modelId: s.model, passwordHint: s.hint, data: s.data, passwordFormat: s.format, passwordLength: s.length,
						hasSession: world.sessions.has(host), isOnline: s.online, isStationary: s.stationary,
					};
				},
				authenticate: async (host, guess) => {
					const s = server(world, host);
					world.events.push({ kind: "auth", host, guess, by: self });
					if (!s.online) return { success: false, code: 503, message: "Service Unavailable" };
					if (s.reply) return { success: false, code: s.reply, message: "Not now" };
					if (guess === s.password) {
						world.sessions.add(host);
						world.logs[host].unshift(JSON.stringify({ code: 200, message: "Success", passwordAttempted: guess }));
						return { success: true, code: 200, message: "Success" };
					}
					world.logs[host].unshift(JSON.stringify({ code: 401, message: "Unauthorized", passwordAttempted: guess }));
					return { success: false, code: 401, message: "Unauthorized" };
				},
				connectToSession: (host, password) => {
					const ok = server(world, host).password === password;
					if (ok) world.sessions.add(host);
					return { success: ok };
				},
				heartbleed: async (host, options = {}) => ({ success: true, code: 200, message: "Success", logs: world.logs[server(world, host).online ? host : ""]?.slice(0, options.logsToCapture ?? 1) ?? [] }),
				getBlockedRam: (host) => server(world, host).blocked,
				memoryReallocation: async (host) => {
					const s = server(world, host);
					world.events.push({ kind: "free", host });
					s.blocked = Math.max(0, s.blocked - 1);
					return { success: true };
				},
				getStasisLinkLimit: () => world.stasisLimit,
				getStasisLinkedServers: () => [...world.linked],
				openCache: (file) => {
					world.events.push({ kind: "cache", host: self, file });
					delete files()[file];
					return { success: true, money: 1000 };
				},
				phishingAttack: async () => ({ success: true }),
				unleashStormSeed: () => { world.events.push({ kind: "storm", host: self }); return { success: true }; },
			},
		},
	});
	return ns;
}
