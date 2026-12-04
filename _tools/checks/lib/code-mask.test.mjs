// Pins the masker the test rules read code through: prose blanked, every offset and line kept, and a `/` told apart as
// division, a regex or a comment, since a quote inside a regex read as a string would blank the code after it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeOf, codeOf } from "./code-mask.mjs";

test("comments and the insides of strings blank to spaces, delimiters and newlines kept", () => {
    const blank = (prose) => " ".repeat(prose.length);
    assert.equal(
        codeOf('const a = "x // y"; // note\nlet b = 1; /* two\nlines */ c();'),
        `const a = "${blank("x // y")}"; ${blank("// note")}\nlet b = 1; ${blank("/* two")}\n${blank("lines */")} c();`,
    );
});

test("a template's literal text blanks and its substitutions stay code, nested ones too", () => {
    assert.equal(codeOf("const t = `a ${x + `in ${y}`} b`; f();"), "const t = `  ${x + `   ${y}`}  `; f();");
});

test("a regex literal blanks, quotes inside it included, and a division does not open one", () => {
    assert.equal(codeOf("ok = /it's/.test(s) && a / b / c; f('x');"), "ok = /    /.test(s) && a / b / c; f(' ');");
    assert.equal(codeOf("return /re/u.test(x);"), "return /  /u.test(x);");
});

test("every offset is the file's own: an emoji in a string blanks to its two code units", () => {
    const text = 'const face = "🙂";\ntest.skipIf(x)';
    const code = codeOf(text);
    assert.equal(code.length, text.length);
    assert.equal(code.indexOf("skipIf"), text.indexOf("skipIf"));
});

test("closeOf finds the matching bracket past nested ones and blanked strings", () => {
    const code = codeOf('f(a, g(")"), [1, (2)]) + 1');
    assert.equal(closeOf(code, 1), code.lastIndexOf(")"));
    assert.equal(closeOf(codeOf("f(a"), 1), -1);
});
