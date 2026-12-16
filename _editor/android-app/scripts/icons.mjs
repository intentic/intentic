#!/usr/bin/env node
// Writes the app's icons from the lotus every other icon ladder draws (_site/site/scripts/lotus.mjs, which reads the
// petals out of the site's ornament kit), so the launcher can't drift from the favicon, the desktop app or the
// extension: the launcher's foreground as a VectorDrawable of the five petals, its ground colour, and the Play
// listing's 512px PNG of the same picture. With `--check` it writes nothing and fails when the launcher's resources are
// stale. It leaves the PNG out of that: its bytes follow the rasteriser's version, and CI runs the check with no
// dependencies installed.
//
//   node _editor/android-app/scripts/icons.mjs [--check]
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoRoot } from "../../../_tools/constants/src/node.mjs";
import { EMBER, iconOnGround, petals, petalsCentre, PHONE_GROUND, PHONE_SHARE as SHARE, toPng } from "../../../_site/site/scripts/lotus.mjs";
import { banner, emit } from "./lib/generated.mjs";

const root = repoRoot(import.meta.url);
const app = resolve(import.meta.dirname, `..`);
const SOURCE = `_site/site/scripts/lotus.mjs`;

// The adaptive icon's layer, of which a launcher shows the middle 72 dp, where a circle and a rounded square both cut.
const LAYER = 108;
const VISIBLE = 72;

const argb = (hex) => `#FF${hex.slice(1).toUpperCase()}`;

// One petal of the kit: its outline, the rotation the kit turns it by, and its opacity (1 for the centre one).
const petal = (path) => {
    const d = /\bd="([^"]+)"/u.exec(path)?.[1];
    if (d === undefined) {
        throw new Error(`A petal with no outline: ${path}`);
    }
    const turn = /transform="rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)"/u.exec(path);
    if (path.includes(`transform=`) && turn === null) {
        throw new Error(`A petal turned by something other than rotate(angle x y), which this does not draw: ${path}`);
    }
    const opacity = /opacity="([\d.]+)"/u.exec(path)?.[1];
    return { d, turn: turn && { angle: turn[1], x: turn[2], y: turn[3] }, alpha: opacity === undefined ? undefined : Number(opacity) };
};

const centre = petalsCentre();
const scale = (SHARE * VISIBLE) / centre.height;
const round = (n) => Number(n.toFixed(4));

const pathXml = ({ d, alpha }, indent) =>
    [
        `${indent}<path`,
        `${indent}    android:fillColor="${argb(EMBER)}"`,
        ...(alpha === undefined ? [] : [`${indent}    android:fillAlpha="${alpha}"`]),
        `${indent}    android:pathData="${d}" />`,
    ].join(`\n`);

const petalXml = (one) =>
    one.turn === null
        ? pathXml(one, `        `)
        : [
              `        <group`,
              `            android:rotation="${one.turn.angle}"`,
              `            android:pivotX="${one.turn.x}"`,
              `            android:pivotY="${one.turn.y}">`,
              pathXml(one, `            `),
              `        </group>`,
          ].join(`\n`);

// The kit's coordinates scaled, then moved so the petals' box sits at the layer's centre. The same drawing is the
// monochrome layer (mipmap-anydpi), which a themed launcher tints whole and keeps each petal's opacity.
const foreground = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    banner(`icons.mjs`, SOURCE),
    `<!-- The lotus's five petals in the ember, their height ${SHARE} of the ${VISIBLE} dp a launcher shows of this ${LAYER} dp layer. -->`,
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"`,
    `    android:width="${LAYER}dp"`,
    `    android:height="${LAYER}dp"`,
    `    android:viewportWidth="${LAYER}"`,
    `    android:viewportHeight="${LAYER}">`,
    `    <group`,
    `        android:scaleX="${round(scale)}"`,
    `        android:scaleY="${round(scale)}"`,
    `        android:translateX="${round(LAYER / 2 - scale * centre.x)}"`,
    `        android:translateY="${round(LAYER / 2 - scale * centre.y)}">`,
    ...petals().map((path) => petalXml(petal(path))),
    `    </group>`,
    `</vector>`,
    ``,
].join(`\n`);

const ground = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    banner(`icons.mjs`, SOURCE),
    `<resources>`,
    `    <!-- The launcher icon's ground: the dark the iOS build's icon sits on too, so both phones show one picture. -->`,
    `    <color name="launcher_background">${argb(PHONE_GROUND)}</color>`,
    `</resources>`,
    ``,
].join(`\n`);

const check = process.argv.includes(`--check`);
process.exitCode = emit(
    new Map([
        [join(app, `app/src/main/res/drawable/ic_launcher_foreground.xml`), foreground],
        [join(app, `app/src/main/res/values/launcher.xml`), ground],
    ]),
    { check, command: `node _editor/android-app/scripts/icons.mjs`, root },
);

// Play's listing icon: a full 512 px square, which Play rounds itself, so the ground fills it to the edge.
if (!check) {
    const store = join(app, `store-icon-512.png`);
    writeFileSync(store, await toPng(iconOnGround(512, petals(), PHONE_GROUND, SHARE)));
    console.log(`wrote _editor/android-app/store-icon-512.png`);
}
