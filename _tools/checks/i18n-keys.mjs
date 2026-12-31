// Every key a `t()` call asks for exists, every message in a catalog is asked for, and every message compiles.
//
// This is the gate the compiler cannot be: vue-i18n's `t` takes any string whatever `DefineLocaleMessage` says, so a
// typo'd key is not a build error — it is a dotted path drawn in front of a reader. A message the compiler refuses
// (`@` is its link syntax, `|` its plural separator, `{` its placeholder) throws at the first render instead.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";
import { catalogsOf, isCatalog, reachableFrom, readsCatalog } from "./lib/catalog.mjs";
import { keptAnswer } from "./lib/kept.mjs";
import { installed } from "./lib/repo.mjs";

// A test may register a fixture catalog of its own, so a key it asks for says nothing about the shipped ones.
const isCallSite = (path) => /\.(?:ts|vue)$/.test(path) && !path.endsWith(".d.ts") && !path.endsWith(".test.ts") && readsCatalog(path);

// A call this rule can resolve: `t` with a literal first argument, and `<i18n-t keypath="…">`, which is the same ask
// spelled as markup. A key built from a variable cannot be resolved by anything static: the prefix before `${` is
// kept instead, so the messages under it are not then reported as dead.
const CALL = /(?<![.\w])t\(\s*(?:`([^`$]*)`|"([^"]*)"|'([^']*)')/g;
// `t(one ? `a.b` : two ? `c.d` : `e.f`)` asks for all three: a choice as the first argument, and in it every branch that is
// a literal. What a condition compares with (`=== `video``) follows neither a `?` nor a `:`. One inside a `${` picks a piece
// of a key, not a key (DYNAMIC).
const CHOICE = /(?<![.\w])t\(((?:(?!\$\{)[^(),])*\?(?:(?!\$\{)[^(),])*)[,)]/g;
const BRANCH = /[?:]\s*([`"'])([\w.]+)\1(?=\s*(?::|$))/g;
const KEYPATH = /keypath="([^"]*)"/g;
const DYNAMIC = /(?<![.\w])t\(\s*`([^`]*?)\$\{/g;

// The keys `code` asks for by name, each where it does.
export const asksIn = (code) =>
    [
        ...[...code.matchAll(CALL), ...code.matchAll(KEYPATH)].map((match) => ({ index: match.index, key: match[1] ?? match[2] ?? match[3] })),
        ...[...code.matchAll(CHOICE)].flatMap(({ index, 1: choice }) => [...choice.matchAll(BRANCH)].map((branch) => ({ index, key: branch[2] }))),
    ].filter(({ key }) => key !== undefined && key !== "");

const missingIn = (path, code, tree) => {
    const reach = reachableFrom(tree, path);
    // An extension with no catalog has no `t` of its own; one that cannot be parsed is that catalog's finding, not its callers'.
    if (reach.length === 0 || catalogsOf(tree).some(({ problem }) => problem !== undefined)) {
        return [];
    }
    return asksIn(code)
        .filter(({ key }) => !reach.some(({ messages }) => messages.has(key)))
        .map(({ index, key }) => ({ index, why: `${key}: no catalog this file reads has it` }));
};

// The message compiler is vue-i18n's own, so what this accepts is exactly what a render accepts. What it makes of a
// catalog depends on that catalog and that install alone, and compiling every message (~12k) is most of what this rule
// costs after an edit, so each catalog's answer is kept by both (lib/kept.mjs) until either changes.
const COMPILER_HOST = join(repoRoot(import.meta.url), "_editor/web");
const compiler = () => installed(COMPILER_HOST, "vue-i18n");
const uncompilableIn = (path, tree) => {
    const { json, prefix, messages, problem } = catalogsOf(tree).find((catalog) => catalog.path === path);
    if (problem !== undefined) {
        return [{ why: problem, heading: "A message catalog that cannot be parsed, so none of its keys can be checked" }];
    }
    const i18nModule = compiler();
    if (i18nModule === undefined) {
        return [];
    }
    const install = realpathSync(createRequire(join(COMPILER_HOST, "package.json")).resolve("vue-i18n"));
    const refused = keptAnswer("i18n-compiled", [install, JSON.stringify(json)], () => {
        const i18n = i18nModule.createI18n({ legacy: false, locale: "en", fallbackLocale: "en", messages: { en: json }, missingWarn: false, fallbackWarn: false });
        return [...messages.keys()].flatMap((mounted) => {
            const key = mounted.slice(prefix.length);
            try {
                i18n.global.t(key);
                return [];
            } catch (error) {
                return [[key, String(error.message).split("\n")[0]]];
            }
        });
    });
    return refused.map(([key, why]) => ({
        why: `${key}: ${why}`,
        heading: "A message vue-i18n cannot compile, which throws at the first render that needs it (`@`, `|` and `{` are its syntax)",
    }));
};

// The Android app draws the web's own messages, copied by key into its strings.xml (`strings.keys`, read by its
// scripts/strings.mjs, which refuses a key no catalog holds): each key it lists is asked for, even one the web itself
// never calls, as a native control with no web twin may be.
const ANDROID_KEYS = "_editor/android-app/strings.keys";
const androidKeys = (tree) => (tree.read(ANDROID_KEYS) ?? "").split("\n").map((line) => line.trim()).filter((key) => key !== "" && !key.startsWith("#"));

// Intentic OS's own words, which its programs, `ic` on it and its lock screen ask for by their whole name: in quotes in Blood,
// bare behind `os say` in a script. `name` is what its image build calls each language by.
const OS_CATALOG = "_hosts/os/locales/en.json";
const OS_SCRIPTS = "_hosts/os/image/desktop/usr/lib/os/desktop/";
const isOsCallSite = (path) => (/^_hosts\/(?:os\/base|ic\/src\/os)[./].*\.blood$/.test(path) && !path.endsWith("_tests.blood")) || path.startsWith(OS_SCRIPTS);

export const osAsksIn = (path, code, roots) => {
    const key = `(?:${roots.join("|")})(?:\\.\\w+)+`;
    const blood = path.endsWith(".blood");
    const asks = code.matchAll(blood ? new RegExp(`"(${key})"`, "g") : /\bos say ([\w. ]+)/g);
    return {
        asked: [...asks].flatMap((match) => match[1].trim().split(/\s+/).map((name) => ({ index: match.index, key: name }))),
        prefixes: blood ? [...code.matchAll(new RegExp(`"((?:${roots.join("|")})\\.[\\w.]*)\\$\\{`, "g"))].map((match) => match[1]) : [],
    };
};

const osCatalog = (tree) => {
    const { prefix, json, messages } = catalogsOf(tree).find(({ path }) => path === OS_CATALOG);
    return { prefix, messages, roots: Object.keys(json).filter((name) => json[name] instanceof Object) };
};

const missingInOs = (path, code, tree) => {
    const { prefix, messages, roots } = osCatalog(tree);
    return osAsksIn(path, code, roots)
        .asked.filter(({ key }) => !messages.has(prefix + key))
        .map(({ index, key }) => ({ index, why: `${key}: ${OS_CATALOG} does not have it` }));
};

// Dead messages: a catalog carrying a key nobody asks for is a translation somebody will pay for twice. Only the whole
// tree shows one, since a few files are not the call sites that would vouch for it.
const deadIn = (tree, codeOf) => {
    const catalogs = catalogsOf(tree);
    if (catalogs.some(({ problem }) => problem !== undefined)) {
        return [];
    }
    const sites = tree.paths().filter((path) => isCallSite(path) && reachableFrom(tree, path).length > 0);
    tree.load(sites);
    const codes = sites.map((path) => codeOf(tree.read(path)));
    const { prefix: osPrefix, roots } = osCatalog(tree);
    const osSites = tree.paths().filter(isOsCallSite);
    tree.load(osSites);
    const osAsks = osSites.map((path) => osAsksIn(path, codeOf(tree.read(path)), roots));
    const osKeys = ["name", ...osAsks.flatMap(({ asked: all }) => all.map(({ key }) => key))].map((key) => osPrefix + key);
    const asked = new Set([...codes.flatMap((code) => asksIn(code).map(({ key }) => key)), ...androidKeys(tree), ...osKeys]);
    const dynamic = codes.flatMap((code) => [...code.matchAll(DYNAMIC)].map((match) => match[1]));
    const prefixes = [...new Set([...dynamic, ...osAsks.flatMap((asks) => asks.prefixes.map((start) => osPrefix + start))])].filter((prefix) => prefix !== "");
    return catalogs.flatMap(({ path, prefix, messages }) =>
        [...messages.keys()]
            .filter((key) => !asked.has(key) && !prefixes.some((start) => key.startsWith(start)))
            .map((key) => ({
                path,
                why: key.slice(prefix.length),
                heading: "A message nobody asks for: dead weight in every language it is translated into (delete it, or call it)",
            })),
    );
};

export const rules = [
    {
        id: "i18n-keys",
        subjects: (path) => isCatalog(path) || isCallSite(path) || isOsCallSite(path),
        // A doc comment naming a key is prose about the layer, not an ask for a message: `t("title")` in the kit's own
        // documentation must not be read as a call site.
        comments: "code",
        allow: false,
        crossFile: true,
        find: (_text, path, { code, tree }) => {
            if (isCatalog(path)) {
                return uncompilableIn(path, tree);
            }
            return isOsCallSite(path) ? missingInOs(path, code, tree) : missingIn(path, code, tree);
        },
        whole: deadIn,
        partial: () => (compiler() === undefined ? "its messages not compiled: vue-i18n needs node_modules, and this ran before the install" : undefined),
        heading: "A `t()` key no catalog holds, which renders as its own dotted path in front of a reader",
    },
];
