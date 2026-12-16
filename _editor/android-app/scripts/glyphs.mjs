#!/usr/bin/env node
// Writes the glyphs a transcript row draws from the web's own icon pack: the core names each by number and by its name
// on the web (`glyphs!` in _editor/mobile-core/src/conversation/row.rs), and this turns that icon's paths
// (_editor/ui/src/icons, the 24-unit box drawn with a square-capped 2-unit stroke and, for some, a solid fill) into a
// VectorDrawable per glyph, and conversation/Glyphs.kt, which finds the drawable for a span's number. It also draws the
// composer's model press as the web's ProviderLogo does: each provider's brand mark (_tools/constants
// provider-logos.ts, filled with the rule the web fills it with), the glyphs that stand in for a provider with none
// (providerGlyph), and conversation/ProviderMarks.kt, which finds the drawable for the mark the core names. And the
// icons a sandbox logo made with the web's Stylize logo wears (LOGO_ICONS in its presets.ts), with shell/LogoGlyphs.kt,
// which finds the drawable for the icon the core reads off the logo. With `--check` it writes nothing and fails when
// any of them is stale.
//
//   node _editor/android-app/scripts/glyphs.mjs [--check]
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repoRoot } from "../../../_tools/constants/src/node.mjs";
import { banner, emit } from "./lib/generated.mjs";

const root = repoRoot(import.meta.url);
const app = resolve(import.meta.dirname, `..`);
const TABLE = `_editor/mobile-core/src/conversation/row.rs`;
const ICONS = `_editor/ui/src/icons/iconSets.ts`;
const LOGOS = `_tools/constants/src/provider-logos.ts`;
const PRESETS = `_editor/web/src/features/sandbox/overview/logo/presets.ts`;
// The web's stand-ins for a provider with no brand (providerCatalog.ts providerGlyph): the trial, a model running in the
// sandbox, a server it was pointed at, an installed agent.
const STAND_INS = [`gift`, `cpu`, `server`, `sparkles`];

// The icon pack is TypeScript importing its siblings by their built names (`./statusGlyphs.js`): read from source.
registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith(`.`) && specifier.endsWith(`.js`) && context.parentURL?.endsWith(`.ts`)) {
            const source = new URL(specifier.replace(/\.js$/u, `.ts`), context.parentURL);
            if (existsSync(fileURLToPath(source))) {
                return next(source.href, context);
            }
        }
        return next(specifier, context);
    },
});
const { ICONS: icons } = await import(pathToFileURL(join(root, ICONS)).href);
const { PROVIDER_BRAND_PATHS: brands, providerFillRule } = await import(pathToFileURL(join(root, LOGOS)).href);

// The Stylize logo's icons, read from the web's list rather than imported: presets.ts imports the UI package by name.
const presetList = /export const LOGO_ICONS = \[([^\]]*)\]/u.exec(readFileSync(join(root, PRESETS), `utf8`))?.[1] ?? ``;
const LOGO_ICONS = [...presetList.matchAll(/`([a-z0-9-]+)`/gu)].map(([, name]) => name);
if (LOGO_ICONS.length === 0) {
    throw new Error(`${PRESETS} lists no LOGO_ICONS`);
}

const table = [...readFileSync(join(root, TABLE), `utf8`).matchAll(/^\s+([A-Z_]+) = (\d+) => "([a-z0-9-]+)",$/gmu)].map(
    ([, constant, id, name]) => ({ constant, id: Number(id), name }),
);
if (table.length === 0) {
    throw new Error(`${TABLE} names no glyphs`);
}

// Redesign area 3 (shell): glyphs the app's own chrome draws, beside the rows' table: the bottom bar's tiles, the board's
// top bar, the sheets and More. Drawn as `R.drawable.glyph_<name>`, with no number of their own.
const CHROME = [
    `robot`,
    `folder`,
    `ellipsis`,
    `user`,
    `cloud`,
    `plus`,
    `envelope`,
    `browsers`,
    `plug`,
    `bell`,
    `discord`,
    `sign-out`,
    `external-link`,
    `database`,
    `sliders-h`,
    `cloud-upload`,
    // Redesign area 3b (shell): the board's moon, at rest and lit.
    `moon`,
    `moon-fill`,
];
// The dock's tabs (shell/Dock.kt), each drawn a second way for the picked one: the outline's closed shapes filled at a
// quarter of the ink under the same strokes, as `glyph_<name>_picked`. The web's pack has no filled set; this is the
// outline's own shape, so the two never differ but in the fill.
const PICKED = [`robot`, `folder`, `users`, `play`, `ellipsis`];
const PICKED_FILL = `0.24`;

for (const name of CHROME) {
    if (!table.some((glyph) => glyph.name === name)) {
        table.push({ constant: undefined, id: undefined, name });
    }
}

const resource = (name) => `glyph_${name.replaceAll(`-`, `_`)}`;
const brandResource = (brand) => `provider_${brand}`;

// An outline's subpaths that close (`…Z`): split where an absolute move starts one, as the pack writes them.
const closedShapes = (outline) =>
    outline
        .split(/(?=M)/)
        .map((part) => part.trim())
        .filter((part) => /z$/i.test(part))
        .join(` `);

const drawable = ({ name, picked = false }) => {
    const glyph = icons[name];
    if (glyph === undefined) {
        throw new Error(`the web's icon pack has no "${name}" (${TABLE})`);
    }
    return [
        `<?xml version="1.0" encoding="utf-8"?>`,
        banner(`glyphs.mjs`, ICONS),
        `<vector xmlns:android="http://schemas.android.com/apk/res/android"`,
        `    android:width="24dp"`,
        `    android:height="24dp"`,
        `    android:viewportWidth="24"`,
        `    android:viewportHeight="24">`,
        ...(picked && glyph.outline && closedShapes(glyph.outline)
            ? [
                  `    <path`,
                  `        android:pathData="${closedShapes(glyph.outline)}"`,
                  `        android:fillColor="#FF000000"`,
                  `        android:fillAlpha="${PICKED_FILL}" />`,
              ]
            : []),
        ...(glyph.outline
            ? [
                  `    <path`,
                  `        android:pathData="${glyph.outline}"`,
                  `        android:strokeColor="#FF000000"`,
                  `        android:strokeWidth="2"`,
                  `        android:strokeLineCap="square"`,
                  `        android:strokeLineJoin="miter"`,
                  `        android:strokeMiterLimit="2" />`,
              ]
            : []),
        ...(glyph.solid ? [`    <path`, `        android:pathData="${glyph.solid}"`, `        android:fillColor="#FF000000" />`] : []),
        `</vector>`,
        ``,
    ].join(`\n`);
};

// A brand's mark: one filled path in the 24-unit box, even-odd where its source draws it so.
const mark = (brand) =>
    [
        `<?xml version="1.0" encoding="utf-8"?>`,
        banner(`glyphs.mjs`, LOGOS),
        `<vector xmlns:android="http://schemas.android.com/apk/res/android"`,
        `    android:width="24dp"`,
        `    android:height="24dp"`,
        `    android:viewportWidth="24"`,
        `    android:viewportHeight="24">`,
        `    <path`,
        `        android:pathData="${brands[brand]}"`,
        ...(providerFillRule(brand) === `evenodd` ? [`        android:fillType="evenOdd"`] : []),
        `        android:fillColor="#FF000000" />`,
        `</vector>`,
        ``,
    ].join(`\n`);

const glyphs = [...new Set([...table.map(({ name }) => name), ...STAND_INS, ...LOGO_ICONS])];

const marks = [
    `// GENERATED by _editor/android-app/scripts/glyphs.mjs from ${LOGOS} and ${ICONS}: do not edit.`,
    `// Run \`node _editor/android-app/scripts/glyphs.mjs\`.`,
    `package dev.intentic.app.conversation`,
    ``,
    `import dev.intentic.app.R`,
    ``,
    `/** What the composer's model press wears (the web's \`ProviderLogo\`): a brand's mark, or the glyph standing in for one. */`,
    `object ProviderMarks {`,
    `    /** The drawable for [mark], a brand or a stand-in's name as \`ModelProvider.mark\` says it; 0 for one this build does not know. */`,
    `    fun drawable(mark: String): Int =`,
    `        when (mark) {`,
    ...Object.keys(brands).map((brand) => `            "${brand}" -> R.drawable.${brandResource(brand)}`),
    ...STAND_INS.map((name) => `            "${name}" -> R.drawable.${resource(name)}`),
    `            else -> 0`,
    `        }`,
    `}`,
    ``,
].join(`\n`);

const kotlin = [
    `// GENERATED by _editor/android-app/scripts/glyphs.mjs from ${TABLE}: do not edit.`,
    `// Run \`node _editor/android-app/scripts/glyphs.mjs\`.`,
    `package dev.intentic.app.conversation`,
    ``,
    `import dev.intentic.app.R`,
    ``,
    `/** The web's glyphs a row draws, by the number an icon span carries (\`row.rs\`'s \`glyphs!\`). */`,
    `object Glyphs {`,
    ...table.filter(({ id }) => id !== undefined).map(({ constant, id }) => `    const val ${constant} = ${id}`),
    ``,
    `    /** Glyph [id]'s drawable, or 0 for a number this build does not know. */`,
    `    fun drawable(id: Int): Int =`,
    `        when (id) {`,
    ...table.filter(({ id }) => id !== undefined).map(({ id, name }) => `            ${id} -> R.drawable.${resource(name)}`),
    `            else -> 0`,
    `        }`,
    `}`,
    ``,
].join(`\n`);

const logoGlyphs = [
    `// GENERATED by _editor/android-app/scripts/glyphs.mjs from ${PRESETS}: do not edit.`,
    `// Run \`node _editor/android-app/scripts/glyphs.mjs\`.`,
    `package dev.intentic.app.shell`,
    ``,
    `import dev.intentic.app.R`,
    ``,
    `/** The icons a sandbox logo made with the web's Stylize logo wears (its \`LOGO_ICONS\`), by their names there. */`,
    `object LogoGlyphs {`,
    `    /** The drawable for [icon], as \`SandboxLogo.Glyph\` names it; 0 for one this build does not know. */`,
    `    fun drawable(icon: String): Int =`,
    `        when (icon) {`,
    ...LOGO_ICONS.map((name) => `            "${name}" -> R.drawable.${resource(name)}`),
    `            else -> 0`,
    `        }`,
    `}`,
    ``,
].join(`\n`);

const res = join(app, `app/src/main/res/drawable`);
process.exitCode = emit(
    new Map([
        ...glyphs.map((name) => [join(res, `${resource(name)}.xml`), drawable({ name })]),
        ...PICKED.map((name) => [join(res, `${resource(name)}_picked.xml`), drawable({ name, picked: true })]),
        ...Object.keys(brands).map((brand) => [join(res, `${brandResource(brand)}.xml`), mark(brand)]),
        [join(app, `app/src/main/kotlin/dev/intentic/app/conversation/Glyphs.kt`), kotlin],
        [join(app, `app/src/main/kotlin/dev/intentic/app/conversation/ProviderMarks.kt`), marks],
        [join(app, `app/src/main/kotlin/dev/intentic/app/shell/LogoGlyphs.kt`), logoGlyphs],
    ]),
    { check: process.argv.includes(`--check`), command: `node _editor/android-app/scripts/glyphs.mjs`, root },
);
