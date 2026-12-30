#!/usr/bin/env node
// Run `node _tools/scripts/fonts.mjs` for every target, or append `site` to regenerate only the site.
// Self-hosting keeps fonts available offline and behind content blockers. Output is committed.
// Re-run when a family, weight range or subset changes here.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";

const root = repoRoot(import.meta.url);

// Google serves woff2 only to a browser it believes supports it; with node's own agent it answers with ttf.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

// Latin and latin-ext only. Every other subset Google offers — cyrillic, greek, vietnamese — is weight nobody on
// these pages reads, and the ranges below keep the browser from downloading a file for characters that never appear.
const SUBSETS = ["latin", "latin-ext"];

/**
 * A family, as a request rather than a file: `weights` is what goes to Google, and a variable family answers with
 * ONE file covering the range however many weights are asked for. Asking for a narrower range than the face has
 * costs nothing and silently clamps anything outside it, so these ask for the whole axis where there is one.
 */
const FAMILIES = {
    "public-sans": { family: "Public+Sans", weights: "100..900", css: "Public Sans", ascent: 0.95, descent: 0.225, cap: 0.723 },
    spectral: { family: "Spectral", weights: "200;300;400;500;600;700;800", css: "Spectral", ascent: 1.059, descent: 0.463, cap: 0.66 },
    lora: { family: "Lora", weights: "400..700", css: "Lora", ascent: 1.006, descent: 0.274, cap: 0.7 },
    "baloo-2": { family: "Baloo+2", weights: "400..800", css: "Baloo 2", ascent: 1.078, descent: 0.524, cap: 0.613 },
    // The site prints one word in this face, its own name: these five letters are 2 KB, where the face was 33 KB of every
    // first visit. `text` asks for the letters alone, and the file answers for nothing else. Its weight is the look's to
    // say (400 by night, 500 on paper), so the whole axis stays.
    "baloo-2-wordmark": { family: "Baloo+2", weights: "400..800", text: "ceint", css: "Baloo 2", ascent: 1.078, descent: 0.524, cap: 0.613 },
    "jetbrains-mono": { family: "JetBrains+Mono", weights: "100..800", css: "JetBrains Mono", ascent: 1.02, descent: 0.3, cap: 0.73 },
};

// CAPITALS IN THE MIDDLE OF THEIR LINE, IN EVERY FACE (2026-12-22). Whatever a row centres beside words (an icon, a
// logo, a switch, a digit in a disc) is centred on the line's box, so it is level with the words only where the capitals
// are in the middle of that box too. Each `ascent`, `descent` and `cap` above is the face's own (hhea, and the height of
// its H, in ems); the pair written into its `@font-face` keeps their sum, so no line changes height, and splits it evenly
// round the capitals. LINE_ROUNDING is the rest of it: Chromium and WebKit round ascent and descent to whole pixels and
// round the space above a line DOWN, which set letters up to 1.3px high at the app's sizes, by a different amount at
// each. 0.02em is the push that leaves the least error over the type scale, the text sizes and 100 to 200% displays.
// Before this, the correct row was a special one (`items-baseline`) and the ordinary one (`items-center`) was wrong.
// Safari reads these descriptors from 27.3; an older one sets type as it did before.
const LINE_ROUNDING = 0.02;
const percent = (ems) => `${Number((ems * 100).toFixed(2))}%`;
const metricsOf = ({ ascent, descent, cap }) => [
    `    ascent-override: ${percent((ascent + descent + cap) / 2 + LINE_ROUNDING)};`,
    `    descent-override: ${percent((ascent + descent - cap) / 2 - LINE_ROUNDING)};`,
    `    line-gap-override: 0%;`,
];

// Which package serves which faces, and where its stylesheet goes.
const TARGETS = [
    {
        label: "app",
        fonts: "_editor/web/public/fonts",
        css: "_editor/web/src/styles/faces.css",
        url: "/fonts",
        families: ["public-sans", "spectral", "baloo-2", "jetbrains-mono"],
    },
    {
        label: "site",
        fonts: "_site/site/public/fonts",
        css: "_site/site/src/styles/faces.css",
        url: "/fonts",
        // The site sets no code in a webfont — its code blocks take the system mono stack.
        families: ["public-sans", "lora", "baloo-2-wordmark"],
    },
    {
        label: "app",
        fonts: "_editor/desktop-app/public/fonts",
        css: "_editor/desktop-app/src/styles/faces.css",
        url: "/fonts",
        // The launcher wears the entry skin but draws no carved headline, so it needs no display serif.
        families: ["public-sans", "baloo-2", "jetbrains-mono"],
    },
    {
        label: "webext",
        fonts: "_devices/webext/static/fonts",
        css: "_devices/webext/static/faces.css",
        // Relative, since the popup is a page inside the extension package and the same file opens as dist/preview.html.
        url: "fonts",
        // The popup sets its words in the app's face, and a script it asks about, code and all, in its mono.
        families: ["public-sans", "jetbrains-mono"],
    },
];

const field = (body, name) => new RegExp(`${name}:\\s*([^;]+);`, "u").exec(body)?.[1]?.trim();

// Google names each block's subset in a comment above it, except a sheet asked for by its letters, which is one block.
const blocksIn = (css) =>
    [...css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/gu)]
        .map(([, subset, body]) => ({
            subset: subset ?? "",
            weight: field(body ?? "", "font-weight"),
            url: /src:\s*url\(([^)]+)\)/u.exec(body ?? "")?.[1]?.trim(),
            range: field(body ?? "", "unicode-range"),
        }))
        .filter((block) => block.weight !== undefined && block.url !== undefined && block.range !== undefined);

/** A variable family answers with one URL for every weight asked for; a static one answers with several. */
const byFile = (group) => {
    const grouped = new Map();
    for (const block of group) {
        grouped.set(block.url, [...(grouped.get(block.url) ?? []), block]);
    }
    return [...grouped].map(([url, weights]) => {
        // A variable family asked for a RANGE comes back as one block whose `font-weight` is already "100 900";
        // parsing that as a number gives NaN, so a single block keeps its own value and only several are spanned.
        const numbers = weights.map((block) => Number(block.weight)).filter((weight) => Number.isFinite(weight));
        const span = numbers.length > 1 ? `${Math.min(...numbers)} ${Math.max(...numbers)}` : (weights[0].weight ?? "400");
        return { url, range: weights[0].range, span };
    });
};

const download = async (id, spec, subset, { url, span, range }) => {
    const body = await fetch(url, { headers: { "User-Agent": UA } });
    if (!body.ok) {
        throw new Error(`${id} ${span}: ${body.status} for ${url}`);
    }
    return {
        file: `${[id, span.replace(/\s+/gu, "-"), subset].filter((part) => part !== "").join("-")}.woff2`,
        css: spec.css,
        metrics: metricsOf(spec),
        weight: span,
        range,
        bytes: Buffer.from(await body.arrayBuffer()),
    };
};

/** Fetches one family's subsets, returning what to write. Memoised, since both targets want most of the same faces. */
const cache = new Map();
const faceFor = async (id) => {
    const held = cache.get(id);
    if (held !== undefined) {
        return held;
    }
    const spec = FAMILIES[id];
    const letters = spec.text === undefined ? "" : `&text=${spec.text}`;
    const href = `https://fonts.googleapis.com/css2?family=${spec.family}:wght@${spec.weights}&display=swap${letters}`;
    const sheet = await fetch(href, { headers: { "User-Agent": UA } });
    if (!sheet.ok) {
        throw new Error(`${id}: Google answered ${sheet.status} for ${href}`);
    }
    const blocks = blocksIn(await sheet.text());
    const faces = [];
    for (const subset of spec.text === undefined ? SUBSETS : [""]) {
        const group = blocks.filter((block) => block.subset === subset);
        if (group.length === 0) {
            throw new Error(`${id}: no ${subset} subset in ${href}`);
        }
        for (const cut of byFile(group)) {
            faces.push(await download(id, spec, subset, cut));
        }
    }
    cache.set(id, faces);
    return faces;
};

const targetLabel = process.argv[2];
const targets = targetLabel === undefined ? TARGETS : TARGETS.filter((target) => target.label === targetLabel);
if (targets.length === 0) {
    throw new Error(`Unknown font target: ${targetLabel}`);
}

for (const target of targets) {
    await mkdir(join(root, target.fonts), { recursive: true });
    const rules = [
        `/* GENERATED by _tools/scripts/fonts.mjs — do not edit. Self-hosted so nothing here needs a network to set`,
        `   type: a workspace with no egress renders in the face it was designed in, not in the system fallback. */`,
    ];
    let written = 0;
    let bytes = 0;
    for (const id of target.families) {
        for (const face of await faceFor(id)) {
            await writeFile(join(root, target.fonts, face.file), face.bytes);
            written += 1;
            bytes += face.bytes.length;
            rules.push(
                `@font-face {`,
                `    font-family: "${face.css}";`,
                `    font-style: normal;`,
                `    font-weight: ${face.weight};`,
                `    font-display: swap;`,
                `    src: url("${target.url}/${face.file}") format("woff2");`,
                ...face.metrics,
                `    unicode-range: ${face.range};`,
                `}`,
            );
        }
    }
    await writeFile(join(root, target.css), `${rules.join("\n")}\n`);
    console.log(`${target.label.padEnd(5)} ${written} files, ${(bytes / 1024).toFixed(0)} KB -> ${target.fonts}`);
}
