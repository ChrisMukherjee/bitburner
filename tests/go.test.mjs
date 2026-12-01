// go/go-plan.js (which opponents come first) and go/choose-move.js (move search on tiny boards).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeNs } from "./support/fake-ns.mjs";
import { loadConfig } from "/utils/config.js";
import { planSignals, goOrder, DEFAULT_ROTATION } from "/go/go-plan.js";
import { chooseMove, play, toGrid, toBoard, Game, playoutMove } from "/go/choose-move.js";

const config = loadConfig(fakeNs());
const fresh = () => Date.now() - 60_000;
const stale = () => Date.now() - 3 * 3600_000;
// The game's peek hands back what was written; the fake stores JSON text, so the gang summary (written as an object) is parsed here.
const nsWith = (ports) => fakeNs({
	ports,
	overrides: { peek: (port) => { const raw = ports[port]; return port === 28 && raw ? raw : raw === undefined ? "NULL PORT DATA" : JSON.stringify(raw); } },
});

test("plan signals are all false when no mechanic posted anything", () => {
	assert.deepEqual(planSignals(nsWith({})), { gang: false, bladeburner: false, repGoals: false });
});

test("plan signals: a fresh gang summary, a running Bladeburner state and an open Daedalus rep goal", () => {
	const signals = planSignals(nsWith({
		28: { time: fresh() },
		36: { state: "run", stateTime: fresh() },
		23: { time: fresh(), goals: { Daedalus: { rep: 5000 } } },
	}));
	assert.deepEqual(signals, { gang: true, bladeburner: true, repGoals: true });
});

test("plan signals ignore stale posts and a Bladeburner that is only holding or off", () => {
	const old = planSignals(nsWith({
		28: { time: stale() },
		36: { state: "run", stateTime: stale() },
		23: { time: stale(), goals: { Daedalus: { rep: 5000 } } },
	}));
	assert.deepEqual(old, { gang: false, bladeburner: false, repGoals: false });
	assert.equal(planSignals(nsWith({ 36: { state: "hold", stateTime: fresh() } })).bladeburner, false);
	assert.equal(planSignals(nsWith({ 23: { time: fresh(), goals: { Daedalus: { rep: 0 } } } })).repGoals, false);
	assert.equal(planSignals(nsWith({ 23: { time: fresh(), goals: {} } })).repGoals, false);
});

test("goOrder with nothing running is the focus, then the rotation, with no duplicates", () => {
	const { order, boosted } = goOrder(nsWith({}), config, "Netburners");
	assert.deepEqual(boosted, []);
	assert.equal(order[0], "Netburners");
	assert.deepEqual(order, ["Netburners", ...config.go.rotation.filter((name) => name !== "Netburners")]);
});

test("goOrder puts the opponents the running plan uses ahead of the focus", () => {
	const ns = nsWith({ 36: { state: "run", stateTime: fresh() }, 23: { time: fresh(), goals: { Daedalus: { rep: 1 } } } });
	const { order, boosted } = goOrder(ns, config, "Netburners");
	assert.deepEqual(order.slice(0, 3), ["Tetrads", "Daedalus", "Netburners"]);
	assert.deepEqual(boosted, [{ opponent: "Tetrads", why: "bladeburner" }, { opponent: "Daedalus", why: "repGoals" }]);
	assert.equal(new Set(order).size, order.length);
});

test("goOrder: --no-plan, --rotation and planAware off all keep the plain order", () => {
	const ns = nsWith({ 36: { state: "run", stateTime: fresh() } });
	assert.deepEqual(goOrder(ns, config, "Slum Snakes", { noPlan: true }).boosted, []);
	const custom = goOrder(ns, config, "Tetrads", { rotation: ["Illuminati", "Netburners"] });
	assert.deepEqual(custom.order, ["Tetrads", "Illuminati", "Netburners"]);
	assert.deepEqual(custom.boosted, []);
	const off = goOrder(ns, { go: { ...config.go, planAware: false } }, "Tetrads");
	assert.deepEqual(off.boosted, []);
});

test("goOrder falls back to the built-in rotation when the config has no go section", () => {
	assert.deepEqual(goOrder(nsWith({}), {}, "Daedalus").order, ["Daedalus", ...DEFAULT_ROTATION.filter((n) => n !== "Daedalus")]);
	assert.deepEqual(goOrder(nsWith({}), { go: { rotation: [] } }, "Daedalus").order[0], "Daedalus");
});

// ---- choose-move: tiny boards. "X" is black, "O" is white, "." empty, "#" offline. Each string is one column x.
const opts = { timeMs: 2000, maxPlayouts: 3000, komi: 0 };

test("game: play() places a stone and removes the captured group", () => {
	// White stone at (1,1) with black on three sides; black plays the fourth.
	const grid = toGrid([".X.", "XO.", ".X."]);
	const result = play(grid, 1, 2, "X");
	assert.ok(result);
	assert.equal(result.captured, 1);
	assert.equal(result.grid[1][1], ".");
	assert.equal(result.grid[1][2], "X");
});

test("game: play() refuses a move on an occupied point and suicide", () => {
	const grid = toGrid([".X.", "X.X", ".X."]);
	assert.equal(play(grid, 0, 1, "O"), null, "occupied");
	assert.equal(play(grid, 1, 1, "O"), null, "suicide into a black eye");
});

test("toGrid and toBoard are inverses", () => {
	const board = ["X.O", "...", "O.X"];
	assert.deepEqual(toBoard(toGrid(board)), board);
});

test("chooseMove returns a legal move on an empty board and never plays on an occupied point", async () => {
	const board = ["XO.", ".O.", "..."];
	const move = await chooseMove(board, "X", [], false, null, opts);
	assert.equal(move.type === "move" || move.type === "pass", true);
	if (move.type === "move") assert.equal(board[move.x][move.y], ".");
});

test("chooseMove takes a capture that wins the game", async () => {
	// White's one stone at (1,1) has a single liberty at (1,2); black captures it there and owns the board.
	const board = ["XXX", "XO.", "XXX"];
	const move = await chooseMove(board, "X", [], false, null, { ...opts, komi: 0.5 });
	assert.equal(move.type, "move");
	assert.deepEqual([move.x, move.y], [1, 2]);
});

test("chooseMove does not fill its own eye", async () => {
	// Black has two eyes at (0,0) and (2,2)... a pass is better than filling either.
	const board = [".X.XX", "XXXXX", "XXXXX", "XXXXX", "XXXX."];
	const move = await chooseMove(board, "X", [], false, null, opts);
	if (move.type === "move") {
		assert.notDeepEqual([move.x, move.y], [0, 0]);
		assert.notDeepEqual([move.x, move.y], [4, 4]);
	}
});

test("chooseMove honours the superko history: it will not recreate an earlier board", async () => {
	// Only one legal point (1,1) is left for black; the history says that result already happened.
	const board = ["X#X", "#.#", "X#X"];
	const after = ["X#X", "#X#", "X#X"];
	const move = await chooseMove(board, "X", [after], false, null, opts);
	assert.equal(move.type, "pass");
});

// --- The board engine inside choose-move.js (Game) and the playout policy. The search is only as good as these rules.
const BLACK = 1, WHITE = 2;
const at = (g, x, y) => x * g.n + y;
const score = (board, komi) => { const g = new Game(board, komi); return g.margin(g.cells); };

test("game: the score is stones plus empty regions that touch one colour only, with komi for white", () => {
	const komi = 5.5;
	assert.equal(score(["X.O", "X.O", "X.O"], komi), 3 - (3 + komi), "the middle column touches both colours: nobody's");
	assert.equal(score(["X..", "X..", "X.."], komi), 3 + 6 - komi, "the right two columns touch only black");
	assert.equal(score(["..O", "..O", "..O"], komi), -(3 + 6 + komi), "mirrored, the region is white's");
	assert.equal(score(["X#.", "X#O", "X#O"], komi), 3 - (2 + 1 + komi), "offline nodes are neither stones nor territory; (0,2) touches only white");
	assert.equal(score(["X#.", "##.", "..."], 0), 1, "a region that touches no stone belongs to nobody");
});

test("an empty region covering almost the whole board is nobody's (as the game scores it)", () => {
	assert.equal(score(["X..", "...", "..."], 0), 1, "eight empty points out of nine: not black's territory");
	assert.equal(score(["XX.", "...", "..."], 0), 2, "seven of nine is still past the size - 3 cut-off");
	assert.equal(score(["XXX", "...", "..."], 0), 3 + 6, "six of nine counts");
});

test("game: a move is legal on an empty point unless it is suicide; suicide that captures is legal", () => {
	// White (0,1) has one liberty, (0,0); white (1,0) still has (2,0)
	let g = new Game([".OX", "OX.", "..."], 0);
	assert.ok(g.isLegal(g.cells, at(g, 0, 0), BLACK), "black fills white's last liberty and captures");
	assert.ok(g.isLegal(g.cells, at(g, 0, 0), WHITE), "white joins its group, which keeps a liberty");
	assert.ok(!g.isLegal(g.cells, at(g, 1, 1), WHITE), "occupied");
	const cells = g.cells.slice();
	assert.ok(g.play(cells, at(g, 0, 0), BLACK));
	assert.equal(cells[at(g, 0, 1)], 0, "the captured stone is removed");
	const quiet = g.cells.slice();
	assert.ok(g.play(quiet, at(g, 2, 2), WHITE), "a plain move with liberties is played");
	assert.equal(quiet[at(g, 2, 2)], WHITE);
	// Black's two stones share one liberty, (0,0); filling it captures nothing
	g = new Game([".XO", "XO.", "O.."], 0);
	assert.ok(!g.isLegal(g.cells, at(g, 0, 0), BLACK), "black filling its own last liberty is suicide");
	assert.ok(g.isLegal(g.cells, at(g, 0, 0), WHITE), "white there captures both black stones");
	const before = g.cells.slice();
	assert.equal(g.play(before, at(g, 0, 0), BLACK), false);
	assert.deepEqual(before, g.cells, "a refused move leaves the board unchanged");
	// A point surrounded by the other colour, which has liberties elsewhere, is suicide
	g = new Game([".X.", "X..", "..."], 0);
	assert.ok(!g.isLegal(g.cells, at(g, 0, 0), WHITE));
	assert.ok(g.isLegal(g.cells, at(g, 0, 0), BLACK));
});

test("liberties are counted once per point across the whole group, and stop at max", () => {
	const g = new Game([".....", ".XX..", ".....", ".....", "....."], 0);
	assert.equal(g.liberties(g.cells, at(g, 1, 1)).length, 6, "a two-stone group in the open has six liberties");
	assert.equal(g.liberties(g.cells, at(g, 1, 1), 2).length, 2);
	assert.equal(g.groupSize(g.cells, at(g, 1, 2)), 2);
	const chain = new Game(["XXX", "..X", "XXX"], 0);
	assert.equal(chain.groupSize(chain.cells, at(chain, 0, 0)), 7, "a group is everything connected, around corners");
	assert.equal(chain.groupSize(chain.cells, at(chain, 2, 0)), 7);
});

test("neighbours and diagonals stop at the edge and skip offline nodes", () => {
	const g = new Game(["...", ".#.", "..."], 0);
	assert.equal(g.nbs[at(g, 0, 0)].length, 2, "corner");
	assert.equal(g.diags[at(g, 0, 0)].length, 0, "the corner's only diagonal is offline");
	assert.equal(g.nbs[at(g, 0, 1)].length, 2, "edge point next to the offline centre");
	assert.equal(g.diags[at(g, 0, 1)].length, 2);
	const open = new Game([".....", ".....", ".....", ".....", "....."], 0);
	assert.deepEqual([open.diags[at(open, 0, 0)].length, open.diags[at(open, 0, 2)].length, open.diags[at(open, 2, 2)].length], [1, 2, 4]);
	assert.deepEqual([open.nbs[at(open, 4, 4)].length, open.nbs[at(open, 4, 2)].length, open.nbs[at(open, 2, 2)].length], [2, 3, 4]);
});

test("an eye: every neighbour ours, and at most one enemy diagonal in the middle, none on the edge", () => {
	let g = new Game(["XXX", "X.X", "XXX"], 0);
	assert.ok(g.isOwnEye(g.cells, at(g, 1, 1), BLACK));
	assert.ok(!g.isOwnEye(g.cells, at(g, 1, 1), WHITE), "not white's");
	g = new Game(["OXX", "X.X", "XXX"], 0);
	assert.ok(g.isOwnEye(g.cells, at(g, 1, 1), BLACK), "one enemy diagonal in the middle is still an eye");
	g = new Game(["OXO", "X.X", "XXX"], 0);
	assert.ok(!g.isOwnEye(g.cells, at(g, 1, 1), BLACK), "two make it a false eye");
	g = new Game(["X.X", "XXX", "..."], 0);
	assert.ok(g.isOwnEye(g.cells, at(g, 0, 1), BLACK), "edge eye with both diagonals ours");
	g = new Game(["X.X", "OXX", "..."], 0);
	assert.ok(!g.isOwnEye(g.cells, at(g, 0, 1), BLACK), "on the edge one enemy diagonal is enough to make it false");
	g = new Game(["X..", "XXX", "..."], 0);
	assert.ok(!g.isOwnEye(g.cells, at(g, 0, 1), BLACK), "an empty neighbour: not an eye");
	g = new Game(["#XX", "X.X", "XXO"], 0);
	assert.ok(!g.isOwnEye(g.cells, at(g, 1, 1), BLACK), "an offline diagonal makes the point an edge one: one enemy diagonal is then enough");
});

test("self-atari: a move that leaves its group one liberty and captures nothing; single-stone throw-ins pass with minSize 2", () => {
	let g = new Game([".O.", "...", "..."], 0);
	assert.ok(g.isSelfAtari(g.cells, at(g, 0, 0), BLACK), "one stone, one liberty left");
	assert.ok(!g.isSelfAtari(g.cells, at(g, 0, 0), BLACK, 2), "a throw-in of one stone is allowed with minSize 2");
	g = new Game(["XO.", ".O.", "..."], 0);
	assert.ok(g.isSelfAtari(g.cells, at(g, 1, 0), BLACK, 2), "two stones, one liberty: too big to throw in");
	g = new Game(["X..", "OX.", "..."], 0);
	assert.ok(!g.isSelfAtari(g.cells, at(g, 2, 0), BLACK), "black (2,0) captures white (1,0), so it is never self-atari");
	assert.deepEqual(g.cells, new Game(["X..", "OX.", "..."], 0).cells, "the check leaves the board as it was");
});

/** playoutMove with Math.random pinned to 0, so the random fallback picks the first sensible empty point. */
function policy(board, color, last) {
	const g = new Game(board, 0);
	const real = Math.random;
	Math.random = () => 0;
	try {
		return playoutMove(g.cells, g, color, last === null ? -1 : at(g, last[0], last[1]), new Int32Array(g.size));
	} finally {
		Math.random = real;
	}
}

test("playouts capture a last move left in atari, and leave one with two liberties to chance", () => {
	const g = new Game(Array(5).fill("....."), 0);
	assert.equal(policy([".....", "..X..", ".XO..", "..X..", "....."], BLACK, [2, 2]), at(g, 2, 3), "white's stone has only (2,3) left");
	assert.equal(policy([".....", "..X..", ".XO..", ".....", "....."], BLACK, [2, 2]), 0,
		"two liberties: no forced capture, the random pick (pinned to the first point)");
});

test("playouts rescue a group the last move put in atari, unless the rescue is itself self-atari", () => {
	const g = new Game(Array(5).fill("....."), 0);
	assert.equal(policy([".....", "..O..", ".OXO.", ".....", "....."], BLACK, [2, 3]), at(g, 3, 2), "black extends to its last liberty and gets three");
	const trap = [".....", "..O..", ".OXO.", ".O.O.", "....."];
	assert.equal(policy(trap, BLACK, [2, 3]), 0, "extending to (3,2) would leave one liberty: not a rescue, so the random pick");
});

test("the random playout move skips stones, own eyes and illegal points, and passes when nothing is left", () => {
	assert.equal(policy(["XO.", "...", "..."], BLACK, null), 2, "the first empty point, not a stone");
	// Black has two eyes, (1,1) and (2,2): black won't fill them, and white can't play either (black keeps the other liberty)
	assert.equal(policy(["XXX", "X.X", "XX."], BLACK, null), -1, "only own eyes left: pass");
	assert.equal(policy(["XXX", "X.X", "XX."], WHITE, null), -1, "only suicide points left: pass");
	assert.equal(policy(["XXX", "X.X", "XXX"], WHITE, null), 4, "the last liberty of a surrounded group is a capture, not a suicide");
});

test("the search stops at maxPlayouts when time allows more", async () => {
	const move = await chooseMove([".....", ".....", ".....", ".....", "....."], "X", [], false, null, { timeMs: 60_000, maxPlayouts: 50, komi: 0 });
	assert.equal(move.playouts, 50);
});
