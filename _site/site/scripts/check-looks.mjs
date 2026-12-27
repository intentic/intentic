#!/usr/bin/env node
// @ts-check
// WHAT KEEPS A CHANGE OF LOOK A ONE-LINE CHANGE (src/styles/look.css). A look can only be swapped if every look answers the same
// names and nothing outside a look has a colour of its own, and neither shows in a diff: a role answered in one look alone is a
// hole the day another is worn, and a literal in a component is a brown button on a blue page. So this fails on:
//   1. a token one look answers and another does not, an answer nobody reads, and a role read that nobody answers,
//   2. a colour, or a question about the reader's scheme, written outside src/styles/looks,
//   3. a look that has parted from the app's look of the same name: the site says it wears the app's material, and the two live
//      in different packages behind different Tailwind themes,
//   4. a look without its picture, and the sign-in screens' light metals, copied from Paper, once they differ.
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { blockTokens, lookColour, lookScheme, lookTokens } from "../src/lib/look/look.ts";
import { sheets, worn } from "./look.mjs";

const root = resolve(import.meta.dirname, "..");
const repo = resolve(root, "../..");
/** @param {string} path */
const read = (path) => readFileSync(resolve(repo, path), "utf8");

/** @type {string[]} */
const failures = [];
/** @param {string} what @param {readonly string[]} where */
const fail = (what, where) => {
    if (where.length > 0) {
        failures.push(`${what}\n${where.map((line) => `    ${line}`).join("\n")}`);
    }
};

// ── 1. one set of names ──────────────────────────────────────────────────────────────────────────────────────────
// `night` is what the dark looks share and is never worn. A look's own ramp is its business, under its own name.
const looks = Object.keys(sheets).filter((name) => name !== "night");
const privately = new RegExp(`^--(?:night|${looks.join("|")})-`, "u");
const answers = new Map(looks.map((look) => [look, lookTokens(look, sheets)]));

const system = read("_site/site/src/styles/system.css");
const house = read("_shared/entry-css/house.css");
const global = read("_site/site/src/styles/global.css");
const derived = new Set([...blockTokens(system).keys(), ...blockTokens(system, "@theme").keys(), ...blockTokens(house).keys()]);
const named = [...blockTokens(global, "@theme").keys()];
const utilities = named.filter((name) => name.startsWith("--color-") && !name.endsWith("-*"));

const asked = new Set(
    [...utilities, ...[...answers.values()].flatMap((tokens) => [...tokens.keys()])].filter((name) => !privately.test(name) && !derived.has(name)),
);
for (const [look, tokens] of answers) {
    fail(
        `src/styles/looks/${look}.css does not answer what the other looks do`,
        [...asked].filter((name) => !tokens.has(name)),
    );
}

const sources = globSync("src/**/*.{astro,css,ts}", { cwd: root })
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => ({ file, text: readFileSync(resolve(root, file), "utf8") }));
const everything = [...sources.map(({ text }) => text), house].join("\n");
const isRead = (/** @type {string} */ name) =>
    everything.includes(`var(${name}`) || everything.includes(`(${name})`) || everything.includes(`"${name}"`);
fail(
    "a token is answered and nothing reads it",
    [...new Set([...answers.values()].flatMap((tokens) => [...tokens.keys()]))].filter(
        (name) => !utilities.includes(name) && !name.startsWith("--font-weight-") && !isRead(name),
    ),
);
// A token the page's own rule declares is that rule's; a role is the look's or the system's.
const known = new Set([...asked, ...derived, ...named]);
fail(
    "a role is read that no look answers and system.css does not derive",
    [...new Set([...everything.matchAll(/var\((--(?:role|ui|color|series|code|house)-[\w-]+)/gu)].map(([, name = ""]) => name))].filter(
        (name) => !known.has(name) && !new RegExp(`${name}\\s*:`, "u").test(everything),
    ),
);

// ── 2. no colour outside a look ──────────────────────────────────────────────────────────────────────────────────
const LITERAL = /#[\da-f]{3,8}\b(?![\w-]*["'])|\b(?:rgba?|hsla?|oklch|oklab)\(\s*[\d.]/iu;
const PALETTE =
    /\b(?:bg|text|border|ring|shadow|fill|stroke|from|via|to|backdrop:bg)-(?:black|white|gray|neutral|stone|slate|zinc|amber|orange|red|green|blue)\b/u;
/** What of a file can paint: a stylesheet whole, a page's `<style>` blocks and its class and style attributes. */
const painted = (/** @type {{ file: string, text: string }} */ { file, text }) =>
    file.endsWith(".css")
        ? [text]
        : file.endsWith(".astro")
          ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gu), ...text.matchAll(/\b(?:class|style)="([^"]*)"/gu)].map(([, part = ""]) => part)
          : [];
const outside = sources.filter(({ file }) => !file.startsWith("src/styles/looks/"));
fail(
    "a colour is written outside src/styles/looks. Read a role, or add one there and answer it in every look",
    outside.flatMap((source) =>
        painted(source)
            .flatMap((part) => part.replaceAll(/\/\*[\s\S]*?\*\//gu, "").split("\n"))
            .filter((line) => LITERAL.test(line) || PALETTE.test(line))
            .map((line) => `${source.file}: ${line.trim().slice(0, 120)}`),
    ),
);
// The one rule outside a look that asks for the scheme hides the other copy of a screenshot (global.css, `.shot-*`).
fail(
    "the reader's scheme is asked for outside src/styles/look.css. A look answers a role instead",
    outside.flatMap(({ file, text }) =>
        file === "src/styles/look.css" || file.startsWith("src/lib/look/")
            ? []
            : [...text.matchAll(/prefers-color-scheme: \w+\)\s*\{\s*([^\n]*)/gu)]
                  .filter(([, rule = ""]) => !rule.includes(".shot-"))
                  .map(([, rule = ""]) => `${file}: ${rule}`),
    ),
);

// ── 3. the app's own looks ───────────────────────────────────────────────────────────────────────────────────────
const semantic = read("_editor/ui/src/styles/semantic-colors.css");
const light = new Map([
    ...blockTokens(read("_editor/ui/src/styles/primitive-colors.css"), "@theme"),
    ...blockTokens(semantic, "@theme"),
    ...blockTokens(semantic, "@theme static"),
    ...blockTokens(semantic),
]);
const sanctumCss = read("_editor/web/src/skins/sanctum.css");
const sanctum = new Map([
    ...light,
    ...blockTokens(semantic, '[data-mode="dark"]'),
    ...blockTokens(sanctumCss, ':root[data-skin|="sanctum"]'),
    ...blockTokens(sanctumCss, '[data-skin|="sanctum"]'),
]);
const sunset = new Map([...sanctum, ...blockTokens(read("_editor/web/src/skins/sunset.css"), '[data-skin="sanctum-sunset"]')]);

// Left: what the app calls it. Right: what the site does. A colour is compared as it is painted, so the two may be written
// differently; anything else as it is written, once its variables are filled in.
/** @type {readonly (readonly [string, string])[]} */
const COLOURS = [
    ["--role-canvas", "--color-canvas"],
    ["--role-card", "--color-card"],
    ["--role-overlay", "--color-overlay"],
    ["--role-line", "--color-line"],
    ["--role-line-strong", "--color-line-strong"],
    ["--role-content", "--color-content"],
    ["--role-muted", "--color-muted"],
    ["--role-subtle", "--color-subtle"],
    // The site's prose link is its brighter metal; the app's is `--role-link`, and they are the same step.
    ["--role-link", "--color-link"],
    ["--role-danger", "--color-danger"],
    ["--role-success", "--color-success"],
    ["--role-warning", "--color-warning"],
    ["--role-terminal", "--role-code-fill"],
];
/** @type {readonly (readonly [string, string])[]} */
const DARK_COLOURS = [
    ["--sanctum-gold", "--color-gold"],
    ["--sanctum-shadow", "--color-ground"],
    ["--sanctum-basalt", "--role-btn-fill"],
    ["--sanctum-basalt-lit", "--role-btn-fill-hover"],
    ["--sanctum-basalt-sunk", "--role-btn-fill-press"],
];
const LIGHTING = [
    "--ui-lip",
    "--ui-lip-bright",
    "--ui-edge",
    "--ui-edge-line",
    "--ui-room-light",
    "--ui-plate",
    "--ui-plate-shadow",
    "--ui-card-shadow",
    "--ui-drop-sm",
    "--ui-drop-lg",
];

/** @param {ReadonlyMap<string, string>} tokens @param {string} name @returns {string} */
const written = (tokens, name) =>
    (tokens.get(name) ?? "(missing)")
        .replaceAll(/var\((--[\w-]+)\)/gu, (_, inner) => written(tokens, inner))
        .replaceAll(/\(\s+|\s+\)/gu, (edge) => edge.trim())
        .replaceAll(/#fff\b/gu, "white");

/** @type {Record<string, { app: ReadonlyMap<string, string>, colours: typeof COLOURS }>} */
const TWINS = {
    paper: { app: light, colours: COLOURS },
    sanctum: { app: sanctum, colours: [...COLOURS, ...DARK_COLOURS] },
    sunset: { app: sunset, colours: [...COLOURS, ...DARK_COLOURS] },
};
for (const [look, tokens] of answers) {
    const twin = TWINS[look];
    if (twin === undefined) {
        continue;
    }
    const site = new Map([...blockTokens(house), ...blockTokens(system), ...tokens]);
    const parted = [
        ...twin.colours.map(([appName, name]) => ({
            appName,
            name,
            app: lookColour(twin.app, appName, "--role-canvas"),
            here: lookColour(site, name),
        })),
        ...LIGHTING.map((name) => ({ appName: name, name, app: written(twin.app, name), here: written(site, name) })),
    ].filter(({ app, here }) => app !== here);
    fail(
        `src/styles/looks/${look}.css has parted from the app's look. Copy the app's value across, or move both on purpose`,
        parted.flatMap(({ appName, name, app, here }) => [`${name}`, `  site ${here}`, `  app  ${app}  (${appName})`]),
    );
}

// ── 4. pictures, and the sign-in screens ─────────────────────────────────────────────────────────────────────────
fail(
    "a look has no picture. Put its master at src/assets/plate/<look>.png and run node scripts/plate-art.mjs <look>",
    looks
        .flatMap((look) => ["wide", "phone"].map((cut) => `public/assets/plate/${look}-${cut}.avif`))
        .filter((file) => !existsSync(resolve(root, file)) || !everything.includes(file.replace("public", ""))),
);
fail(
    "look.css wears a look under the other scheme's query",
    worn
        .filter(({ look, media }) => media !== undefined && !media.includes(lookScheme(look, sheets)))
        .map(({ look, media }) => `${look} under ${media}`),
);
// The entry screens keep their own copy of the metals Paper deepens, behind the app's selector.
const entry = blockTokens(read("_shared/entry-css/entry.css"), 'html:not([data-mode="dark"]) .entry');
const paper = answers.get("paper");
fail(
    "_shared/entry-css/entry.css (its light block) has parted from src/styles/looks/paper.css",
    [
        ["--house-bronze-fill", "--house-bronze-fill"],
        ["--house-bronze-body", "--house-bronze-body"],
        ["--scrim", "--role-scrim"],
    ].flatMap(([there = "", here = ""]) =>
        entry.get(there) === paper?.get(here) ? [] : [`${there}: ${entry.get(there) ?? "(missing)"}`, `  paper: ${paper?.get(here) ?? "(missing)"}`],
    ),
);

if (failures.length > 0) {
    console.error(`${failures.join("\n\n")}\n`);
    process.exit(1);
}
console.log(
    `${looks.length} looks (${looks.join(", ")}) answer the same ${asked.size} tokens, match the app, and hold every colour the site has. Worn: ${worn.map(({ look }) => look).join(" and ")}.`,
);
