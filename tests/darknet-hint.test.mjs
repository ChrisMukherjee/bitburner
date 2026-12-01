// PHP 5.4 darknet model: Data is the password with its characters sorted (darknet/hint-interpreter.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { anagrams, candidatePasswords, classifyHint, fitsDetails } from "/darknet/hint-interpreter.js";

test("anagrams lists distinct arrangements in order", () => {
	assert.deepEqual(anagrams("558"), ["558", "585", "855"]);
	assert.deepEqual(anagrams("123").length, 6);
	assert.deepEqual(anagrams("ab"), ["ab", "ba"]);
});

test("anagrams stops at the limit", () => {
	assert.equal(anagrams("123456789", 50).length, 50);
});

test("PHP 5.4 candidates are the anagrams of Data", () => {
	const details = { modelId: "PHP 5.4", data: "558", passwordHint: "The key is made from 558", passwordLength: 3, passwordFormat: "numeric" };
	const { candidates } = candidatePasswords(details);
	assert.deepEqual(candidates.slice(0, 3), ["558", "585", "855"]);
});


// ---- the other hint shapes (classifyHint, candidatePasswords, fitsDetails)
const server = (passwordHint, data = "", extra = {}) => ({ modelId: "ZeroLogon", passwordHint, data, passwordFormat: "alphanumeric", passwordLength: 0, ...extra });
const first = (details, transform) => candidatePasswords(details, transform).candidates[0];

test("fitsDetails: the reported length and character set; length 0 means only the empty password", () => {
	assert.ok(fitsDetails("123", { passwordLength: 3, passwordFormat: "numeric" }));
	assert.ok(!fitsDetails("12a", { passwordLength: 3, passwordFormat: "numeric" }));
	assert.ok(!fitsDetails("1234", { passwordLength: 3, passwordFormat: "numeric" }));
	assert.ok(fitsDetails("abC", { passwordLength: 3, passwordFormat: "alphabetic" }));
	assert.ok(!fitsDetails("ab1", { passwordLength: 3, passwordFormat: "alphabetic" }));
	assert.ok(fitsDetails("a1", { passwordLength: 2, passwordFormat: "alphanumeric" }));
	assert.ok(fitsDetails("", { passwordLength: 0, passwordFormat: "numeric" }));
	assert.ok(!fitsDetails("1", { passwordLength: 0, passwordFormat: "numeric" }));
	assert.ok(fitsDetails("a-b", { passwordLength: 3, passwordFormat: "unknown" }), "a format we do not know does not filter");
});

test("classifyHint: no password, a default, a dog, a base, a Roman numeral, data, a stated password, nothing", () => {
	assert.equal(classifyHint(server("This server has no password")), "none");
	assert.equal(classifyHint(server("It still uses the factory default")), "default");
	assert.equal(classifyHint(server("My dog is the password")), "dog");
	assert.equal(classifyHint(server("the base 8 number 702 in base 10")), "base");
	assert.equal(classifyHint(server("it is in hexadecimal")), "base");
	assert.equal(classifyHint(server("a Roman numeral")), "roman");
	assert.equal(classifyHint(server("what is this", "XIV")), "roman", "a numeral in the data is enough");
	assert.equal(classifyHint(server("prove you are human", "a1b2")), "data");
	assert.equal(classifyHint(server("The password is 362")), "stated");
	assert.equal(classifyHint(server("Nobody will ever guess it")), "unknown");
});

test("candidates: none is the empty password; a default and a dog name come from the usual lists, filtered to the length", () => {
	assert.equal(first(server("This server has no password")), "");
	assert.deepEqual(candidatePasswords(server("It still uses the factory default", "", { passwordLength: 4 })).candidates, ["0000"]);
	assert.deepEqual(candidatePasswords(server("It still uses the factory default", "", { passwordLength: 5, passwordFormat: "numeric" })).candidates, ["12345"]);
	assert.deepEqual(candidatePasswords(server("My dog is the password", "", { passwordLength: 5, passwordFormat: "alphabetic" })).candidates.slice(0, 2), ["rover", "laika"], "the five-letter dog names first (the defaults follow as fallbacks)");
});

test("candidates: a number converted between the bases the hint names", () => {
	const conv = (hint, data, length) => first(server(hint, data, { passwordLength: length }));
	assert.equal(conv("the base 8 number 702 in base 10", "8,702", 3), String(parseInt("702", 8)), "Data lists the base first; the number is the last numeral valid in base 8");
	assert.equal(conv("the base 10 number 255 in base 16", "255", 2), (255).toString(16));
	assert.equal(conv("convert this binary number", "101101", 2), String(parseInt("101101", 2)), "binary into base 10 by default");
	assert.equal(conv("hexadecimal: ff", "", 3), "255", "the number can come from the hint itself");
	assert.equal(candidatePasswords(server("the base 8 number in base 10", "99", { passwordLength: 2 })).candidates.includes("99"), true, "9 is no base-8 digit: no conversion, only the fallbacks");
});

test("candidates: a Roman numeral read with subtraction", () => {
	assert.equal(first(server('a Roman numeral: "CLIII"', "", { passwordLength: 3, passwordFormat: "numeric" })), "153");
	assert.equal(first(server("what is this", "XIV", { passwordLength: 2, passwordFormat: "numeric" })), "14");
	assert.equal(first(server("what is this", "MCMXCIV", { passwordLength: 4, passwordFormat: "numeric" })), "1994");
});

test("candidates: a stated password, quoted or not", () => {
	assert.equal(first(server("The password is 362", "", { passwordLength: 3 })), "362");
	assert.equal(first(server('Remember to use "swordfish"', "", { passwordLength: 9 })), "swordfish");
});

test("candidates: data hints try the transform first, then the digits, their reverse, the letters and the data itself", () => {
	const details = server("prove you are human", "a1b2c3", { passwordLength: 0 });
	const all = (transform) => candidatePasswords({ ...details, passwordLength: 3 }, transform).candidates;
	assert.deepEqual(all(), ["123", "321", "abc"]);
	assert.deepEqual(all((data) => data.slice(0, 3)), ["a1b", "123", "321", "abc"], "a transform the caller knows comes first");
	assert.deepEqual(all(() => ["zzz", "yyy"]), ["zzz", "yyy", "123", "321", "abc"], "it may give several");
	const longer = candidatePasswords({ ...details, passwordLength: 6 }).candidates;
	assert.deepEqual(longer, ["a1b2c3"], "the data as it is");
});

test("candidates never repeat and always fit the length and format", () => {
	const details = server('It still uses the factory default "admin"', "admin", { passwordLength: 5, passwordFormat: "alphabetic" });
	const { candidates } = candidatePasswords(details);
	assert.equal(new Set(candidates).size, candidates.length);
	assert.ok(candidates.every((candidate) => fitsDetails(candidate, details)));
	assert.equal(candidates[0], "admin");
});
