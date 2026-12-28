// A button of the Android app looks as the web's button that says the same word: its tier, and the amber a waiting card's
// press wears. The app's words are the web's own, named by key (`_editor/android-app/strings.keys`), so the word is the
// join and nobody keeps a list of pairs. Until 2026-12-28 nothing held the two together but memory: "Send now" was a
// plate on the phone and quiet words on the web, and a waiting card's one press was a tag.
//
// Read: a `button(…)` call whose label (`R.string.…`) and tier (`Ui.Tier.…`) are both written in it, against every
// <Button>, <ChatDecisionButton> and text button in the web's and the kit's templates whose words are a literal `t()`. A
// word the web draws in several looks allows each; a word it draws on no button, or by a look worked out in script, is
// not judged.
import { resourceName } from "../../_editor/android-app/scripts/lib/messages.mjs";
import { blank } from "./lib/templates.mjs";
import { perTree } from "./lib/tree.mjs";

const APP = /^_editor\/android-app\/app\/src\/main\/kotlin\/.*\.kt$/u;
const WEB = /^_editor\/(?:web|ui)\/src\/.*\.vue$/u;
const KIT = "_editor/ui/";
const KEYS = "_editor/android-app/strings.keys";

const TIERS = new Set(["accent", "boring", "quiet"]);
// ChatDecisionButton.vue's own words for the tiers it wears.
const DECISION = { primary: "accent", secondary: "boring", quiet: "quiet" };

const CONTROL = /<(Button|ChatDecisionButton|button)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gu;
const MESSAGE = /(?<![.\w])t\(\s*[`"']([\w.]+)[`"']/gu;

// What an attribute can come to: its literal, or every quoted name in what it is bound to.
const valuesOf = (attrs, name) => {
    const [, bound, value] = new RegExp(String.raw`(?:^|\s)(:?)${name}="([^"]*)"`, "u").exec(attrs) ?? [];
    return value === undefined ? [] : bound === "" ? [value] : [...value.matchAll(/[`']([a-z]+)[`']/gu)].map(([, each]) => each);
};

// The looks one control can wear, as the app would say them; none where script works them out.
const looksOf = (name, attrs) => {
    if (name === "button") {
        return /ui\.(?:textButton|linkButton)\(/u.test(attrs) ? ["quiet"] : [];
    }
    const tiers = name === "Button" ? valuesOf(attrs, "tier").filter((tier) => TIERS.has(tier)) : valuesOf(attrs, "tone").map((tone) => DECISION[tone]);
    const amber = name === "Button" && valuesOf(attrs, "tone").includes("warning");
    return tiers.map((tier) => (amber ? `${tier}, amber` : tier));
};

/** The buttons of one template, `{ key, look }` for each word and look of each, its kit's own words under `ui.`. */
export const webButtons = (path, text) => {
    const scan = blank(text);
    return [...scan.matchAll(CONTROL)].flatMap(({ 0: tag, 1: name, 3: selfClosing, index }) => {
        const end = index + tag.length;
        const close = selfClosing === "" ? scan.slice(end).search(new RegExp(String.raw`</${name}\s*>`, "u")) : -1;
        const attrs = text.slice(index, end);
        const said = `${/:label="[^"]*"/u.exec(attrs)?.[0] ?? ""}\n${close === -1 ? "" : text.slice(end, end + close)}`;
        const keys = new Set([...said.matchAll(MESSAGE)].map(([, key]) => (path.startsWith(KIT) ? `ui.${key}` : key)));
        return looksOf(name, attrs).flatMap((look) => [...keys].map((key) => ({ key, look })));
    });
};

// The call that opens at `open`, to the bracket that closes it.
const callAt = (code, open) => {
    let depth = 0;
    for (let at = open; at < code.length; at++) {
        depth += code[at] === "(" ? 1 : code[at] === ")" ? -1 : 0;
        if (depth === 0) {
            return code.slice(open, at + 1);
        }
    }
    return "";
};

/** The buttons of one Kotlin file, `{ index, name, look }`: where each is, its label's resource and the look it is given. */
export const appButtons = (code) =>
    [...code.matchAll(/\bbutton\(/gu)].flatMap(({ index }) => {
        // What it does when pressed comes after its look, in braces.
        const [given] = callAt(code, index + "button".length).split("{");
        const [name, tier] = [/R\.string\.(\w+)/u.exec(given)?.[1], /Tier\.([A-Z]+)/u.exec(given)?.[1]];
        return name === undefined || tier === undefined ? [] : [{ index, name, look: `${tier.toLowerCase()}${/\bwarns = true\b/u.test(given) ? ", amber" : ""}` }];
    });

const keysByName = perTree((tree) => {
    const keys = (tree.read(KEYS) ?? "").split("\n").map((line) => line.trim());
    return new Map(keys.filter((key) => key !== "" && !key.startsWith("#")).map((key) => [resourceName(key), key]));
});

// Each word's looks on the web, with a file that draws each.
const looksByKey = perTree((tree) => {
    const paths = tree.paths().filter((path) => WEB.test(path));
    tree.load(paths);
    const looks = new Map();
    for (const path of paths) {
        for (const { key, look } of webButtons(path, tree.read(path))) {
            looks.set(key, (looks.get(key) ?? new Map()).set(look, path));
        }
    }
    return looks;
});

const find = (_text, _path, { code, tree }) =>
    appButtons(code).flatMap(({ index, name, look }) => {
        const key = keysByName(tree).get(name);
        const web = looksByKey(tree).get(key);
        return web === undefined || web.has(look)
            ? []
            : [{ index, why: `${key} is ${look} here and ${[...web].map(([each, path]) => `${each} in ${path}`).join(", ")}` }];
    });

// The app's files a changed template answers for: those with a button that says a word one of its buttons says.
const brings = (path, tree) => {
    if (!WEB.test(path)) {
        return [];
    }
    const said = new Set(webButtons(path, tree.read(path) ?? "").map(({ key }) => resourceName(key)));
    return said.size === 0 ? [] : tree.paths().filter((each) => APP.test(each) && appButtons(tree.read(each)).some(({ name }) => said.has(name)));
};

export const rules = [
    {
        id: "app-buttons",
        subjects: (path) => APP.test(path),
        comments: "code",
        idle: true,
        crossFile: true,
        brings,
        find,
        heading:
            "A button of the Android app that does not look as the web's button with the same word (give it the web's tier; where the two really are different asks, `// allow(app-buttons): <why>` above it)",
    },
];
