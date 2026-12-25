import { bundleImportedNames, bundleProblem, bundleSpecifiers, HOST_PUBLISHED_SPECIFIERS, missingImports } from "./bundle.js";

// Every case is a whole bundle and the specifiers it names, in source order. The minified ones are how a bundler
// actually emits: no whitespace a line-anchored scan could lean on.
const CASES: readonly (readonly [string, string, readonly string[]])[] = [
    ["a minified bundle's every import, on one line", `import{ref as e}from"vue";import{x as y}from"lodash";e(y);`, ["vue", "lodash"]],
    ["a default import beside named ones", `import x,{y}from"z";`, ["z"]],
    ["a namespace import", `import*as n from"z";`, ["z"]],
    ["a default and a namespace import", `import d,*as n from"z";`, ["z"]],
    ["a multi-line import", `import {\n    a,\n    b as c,\n} from "@example/server";\n`, ["@example/server"]],
    ["a statement after a closing brace", `function f(){}import{a}from"b";`, ["b"]],
    ["export * from", `export * from "./chunk.js";`, ["./chunk.js"]],
    ["export * as from", `export*as ns from"ns-lib";`, ["ns-lib"]],
    ["export {a} from", `export {a} from "a-lib";export{b as c}from'b-lib'`, ["a-lib", "b-lib"]],
    ["export {} from", `export{}from"empty"`, ["empty"]],
    ["a local export names nothing", `const a=1;export{a};export default a;export const b=2;`, []],
    ["a local export, then an import after a line break", `export {a}\nimport "next"`, ["next"]],
    ["a side-effect import", `import "polyfill";import'other';`, ["polyfill", "other"]],
    ["a dynamic import", `const m=await import("./lazy.js");`, ["./lazy.js"]],
    ["a dynamic import of a hole-less template", "import(`lit`).then(f)", ["lit"]],
    ["a dynamic import with options", `import("data", { with: { type: "json" } })`, ["data"]],
    ["a dynamic import of an expression names no module", `import(name);import("pre"+fix);import(\`t\${x}\`)`, []],
    ["import attributes", `import cfg from "./cfg.json" with { type: "json" };`, ["./cfg.json"]],
    ["quoted binding names", `import {"a-b" as c} from "q";export {c as "d-e"} from "r";`, ["q", "r"]],
    ["a binding called from", `import from from "f";import {from} from "g";`, ["f", "g"]],
    ["a specifier named twice counts once", `import a from"vue";import{b}from"vue";export*from"vue"`, ["vue"]],
    ["the word inside a string", `const s = "import x from 'fake'";const t = 'export * from "fake"';`, []],
    ["the word inside a template", "const s = `import x from 'fake';\nimport('fake')`;", []],
    ["the word inside a template's hole's string", 'const s = `a${"import \'fake\'"}b`;import "real";', ["real"]],
    ["an import inside a template's hole", 'const s = `a${await import("inner")}b`;', ["inner"]],
    ["nested template holes", 'const s=`a${`b${c}d`}e${{f:1}.f}g`;import"after";', ["after"]],
    ["the word inside a line comment", `// import x from "fake"\nimport "real";`, ["real"]],
    ["the word inside a block comment", `/* import x from "fake";\n export * from "fake2" */import "real";`, ["real"]],
    ["a regex holding the word and a quote", `const r=/import x from "fake"/g;import "real";`, ["real"]],
    ["a regex holding a lone quote", `if(/["']/.test(s))x();import{a}from"real";`, ["real"]],
    ["a regex after a keyword", `function f(s){return/'/.test(s)}import"real";`, ["real"]],
    ["a regex with a slash in a class", `const r=/[/"]/;import"real";`, ["real"]],
    ["division is not a regex", `const a=b/2,c=d/3;import"real";`, ["real"]],
    ["division after a call and an index", `x=f(1)/g[0]/2;import"real";`, ["real"]],
    ["a method called import", `loader.import("fake");obj?.import("fake2");class A{import(p){}}`, []],
    ["import.meta", `const u=import.meta.url;import "real";`, ["real"]],
    ["an object key called import or export", `const o={import:"fake",export:"fake2"};`, []],
    ["a private field called import", `class A{#import=1;f(){return this.#import}}`, []],
    ["a hashbang line", `#!/usr/bin/env node\nimport "real";`, ["real"]],
    ["escaped quotes in a string", `const s="\\"import 'fake'\\"";import "real";`, ["real"]],
];

test.each(CASES)("specifiers: %s", (_name, source, expected) => {
    expect(bundleSpecifiers(source)).toEqual([...expected]);
});

test.each([
    ["only what the host publishes", HOST_PUBLISHED_SPECIFIERS.map((specifier, index) => `import*as m${index} from"${specifier}";`).join(""), undefined],
    ["nothing", `export const activate=()=>{};`, undefined],
    ["second files, named ahead of an unpublished module", `import"lodash";import"./a.js";export*from"/b.js"`, "imports a second file (./a.js, /b.js):"],
    ["modules the host does not publish", `import{ref as e}from"vue";import{x as y}from"lodash";import("dayjs")`, "imports lodash, dayjs, which the host does not publish"],
    ["a published package's subpath, which is not the package", `import{h}from"vue/dist/vue.js"`, "imports vue/dist/vue.js, which the host does not publish"],
    ["a name the host does not export", `import{RepoRail as e,RepoPicker as t}from"@intentic/extension-ui";`, "imports RepoRail from @intentic/extension-ui, which this version of the app does not export"],
    ["a name the host exports", `import{RepoPicker as t}from"@intentic/extension-ui";`, undefined],
])("problem: a bundle importing %s", (_name, source, problem) => {
    const said = bundleProblem(source, { "@intentic/extension-ui": ["RepoPicker"] });
    expect(said?.slice(0, problem?.length)).toBe(problem);
});

// A bundle links its static imports by name, so each name it asks of a host module is read off the clause: the
// module's own name, never the local alias a minifier gave it.
const NAMED: readonly (readonly [string, string, Record<string, string[]>])[] = [
    [
        "a minified named import",
        `import{RepoRail as e,Button as t}from"@intentic/extension-ui";`,
        { "@intentic/extension-ui": ["RepoRail", "Button"] },
    ],
    ["a default import beside named ones", `import d,{a as b}from"z";`, { z: ["default", "a"] }],
    ["a default import named `default`", `import{default as d}from"z";`, { z: ["default"] }],
    ["a namespace import names nothing", `import*as n from"z";import d,*as m from"y";`, { z: [], y: ["default"] }],
    ["a quoted name", `import{"a-b"as c}from"q";`, { q: ["a-b"] }],
    ["bindings called from", `import from from"f";import{from}from"g";`, { f: ["default"], g: ["from"] }],
    ["a re-export names what it takes", `export{a as b,c}from"r";export*from"s";export*as t from"u";`, { r: ["a", "c"], s: [], u: [] }],
    ["one module imported twice", `import{a}from"x";import{b,a as c}from"x";`, { x: ["a", "b"] }],
    ["a side-effect or dynamic import names nothing", `import"x";const m=await import("y");`, {}],
];

test.each(NAMED)("names: %s", (_name, source, expected) => {
    expect(Object.fromEntries(bundleImportedNames(source))).toEqual(expected);
});

// The head of a bundle built with whitespace minified: every import and the code after them on one line, and an
// `import(` later in the code.
test("leading reads a minified bundle's imports off its one line and stops at its code", () => {
    const source =
        `"use strict";import{hostSlot as e}from"@intentic/extension-api";import{computed as n,ref as d}from"vue";` +
        `import{Notice as ee,ui as E}from"@intentic/extension-ui";` +
        `var k=Object.defineProperty,A=(e,t,n)=>()=>{if(n)throw n[0];return t};import{late}from"vue";const m=import("x");`;
    expect(Object.fromEntries(bundleImportedNames(source, { leading: true }))).toEqual({
        "@intentic/extension-api": ["hostSlot"],
        vue: ["computed", "ref"],
        "@intentic/extension-ui": ["Notice", "ui"],
    });
    // A module the host map leaves out is not judged.
    expect(missingImports(source, { "@intentic/extension-ui": ["ui"] }, { leading: true })).toEqual([{ specifier: "@intentic/extension-ui", names: ["Notice"] }]);
});
