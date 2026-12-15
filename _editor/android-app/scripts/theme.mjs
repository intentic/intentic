#!/usr/bin/env node
// Writes the app's colours from the web editor's own into res/values/colors.xml (light) and res/values-night/colors.xml
// (dark). First every semantic role semantic-colors.css declares (`--color-<role>: var(--role-<role>)`): light in the
// light scheme, dark in the dark scheme with the Sanctum skin over it (its roles and its primary ramp, skins/sanctum.css),
// since Sanctum is the app's dark look. Then the colours its faces need beyond the roles (lib/faces.mjs): the button
// tiers' plates, the land pill, the card's paint, the bubble, the picked plate, the scrim, the room's light. With
// `--check` it writes nothing and fails when either file is stale.
//
//   node _editor/android-app/scripts/theme.mjs [--check]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoRoot } from "../../../_tools/constants/src/node.mjs";
import { argb } from "./lib/colour.mjs";
import { faceColours } from "./lib/faces.mjs";
import { banner, emit } from "./lib/generated.mjs";
import { roleColours, schemes } from "./lib/roles.mjs";

const root = repoRoot(import.meta.url);
const app = resolve(import.meta.dirname, `..`);
const SOURCE = `_editor/ui/src/styles/semantic-colors.css and primeng.css, and _editor/web/src: skins/sanctum.css, styles.css and features/chat/panel/chat.css`;

const read = (path) => readFileSync(join(root, path), `utf8`);
const kit = (name) => read(`_editor/ui/src/styles/${name}`);
const skin = { name: `sanctum`, css: read(`_editor/web/src/skins/sanctum.css`) };
const primitive = kit(`primitive-colors.css`);
const semantic = kit(`semantic-colors.css`);
const roles = roleColours(primitive, semantic, skin);
const faces = faceColours(
    { kit: kit(`primeng.css`), skin: skin.css, web: read(`_editor/web/src/styles.css`), chat: read(`_editor/web/src/features/chat/panel/chat.css`) },
    schemes(primitive, semantic, skin),
);

const xml = (colours, drawn) =>
    [
        `<?xml version="1.0" encoding="utf-8"?>`,
        banner(`theme.mjs`, SOURCE),
        `<resources>`,
        ...colours.map(([name, value]) => `    <color name="${name}">${value}</color>`),
        `    <!-- The faces' own colours (scripts/lib/faces.mjs says where each is read from). -->`,
        ...drawn.map(([name, colour]) => `    <color name="${name}">${argb(colour)}</color>`),
        `</resources>`,
        ``,
    ].join(`\n`);

const res = join(app, `app/src/main/res`);
process.exitCode = emit(
    new Map([
        [join(res, `values/colors.xml`), xml(roles.light, faces.light)],
        [join(res, `values-night/colors.xml`), xml(roles.dark, faces.dark)],
    ]),
    { check: process.argv.includes(`--check`), command: `node _editor/android-app/scripts/theme.mjs`, root },
);
