#!/usr/bin/env node
// Writes the app's colours from the web editor's own: res/values/colors.xml (light), res/values-night/colors.xml (dark)
// and res/values-mcc998-night/colors.xml (Sunset, the default look; ui/Looks.kt says why a network code names it). First
// every semantic role semantic-colors.css declares (`--color-<role>: var(--role-<role>)`): light in the light scheme,
// dark in the dark scheme with the Sanctum skin over it (its roles and its primary ramp, skins/sanctum.css), since
// Sanctum is the app's dark look, and Sunset with its own sheet over Sanctum's (skins/sunset.css). Then the colours its
// faces need beyond the roles (lib/faces.mjs): the button tiers' plates, the land pill, the card's paint, the bubble,
// the picked plate, the scrim, the room's light. With `--check` it writes nothing and fails when a file is stale.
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
const SOURCE = `_editor/ui/src/styles/semantic-colors.css and primeng.css, and _editor/web/src: skins/sanctum.css, sunset.css and wallpapers.css, styles.css and features/chat/panel/chat.css`;

const read = (path) => readFileSync(join(root, path), `utf8`);
const kit = (name) => read(`_editor/ui/src/styles/${name}`);
const sanctum = { name: `sanctum`, css: read(`_editor/web/src/skins/sanctum.css`) };
const sunset = { name: `sanctum-sunset`, css: read(`_editor/web/src/skins/sunset.css`) };
const skins = { dark: [sanctum], sunset: [sanctum, sunset] };
const primitive = kit(`primitive-colors.css`);
const semantic = kit(`semantic-colors.css`);
const roles = roleColours(primitive, semantic, skins);
const faces = faceColours(
    {
        kit: kit(`primeng.css`),
        skin: sanctum.css,
        sunset: sunset.css,
        wallpapers: read(`_editor/web/src/skins/wallpapers.css`),
        web: read(`_editor/web/src/styles.css`),
        chat: read(`_editor/web/src/features/chat/panel/chat.css`),
    },
    schemes(primitive, semantic, skins),
);

// The ground of the window Android draws before the app's first frame, each look's canvas by name: the system draws that
// window in the phone's own configuration, which knows no look (values/themes.xml, `Starting`).
const canvas = (look) => roles[look].find(([name]) => name === `canvas`)[1];
const starting = [`light`, `dark`, `sunset`].map((look) => [`start_${look}`, canvas(look)]);

const xml = (colours, drawn, named = []) =>
    [
        `<?xml version="1.0" encoding="utf-8"?>`,
        banner(`theme.mjs`, SOURCE),
        `<resources>`,
        ...colours.map(([name, value]) => `    <color name="${name}">${value}</color>`),
        `    <!-- The faces' own colours (scripts/lib/faces.mjs says where each is read from). -->`,
        ...drawn.map(([name, colour]) => `    <color name="${name}">${argb(colour)}</color>`),
        ...named.map(([name, value]) => `    <color name="${name}">${value}</color>`),
        `</resources>`,
        ``,
    ].join(`\n`);

const res = join(app, `app/src/main/res`);
process.exitCode = emit(
    new Map([
        [join(res, `values/colors.xml`), xml(roles.light, faces.light, starting)],
        [join(res, `values-night/colors.xml`), xml(roles.dark, faces.dark)],
        [join(res, `values-mcc998-night/colors.xml`), xml(roles.sunset, faces.sunset)],
    ]),
    { check: process.argv.includes(`--check`), command: `node _editor/android-app/scripts/theme.mjs`, root },
);
