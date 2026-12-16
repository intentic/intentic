// Writes assets/logo.png, the one picture `@capacitor/assets generate` turns into every icon and splash
// (mobile-release.yml): the lotus every other icon ladder draws (_site/site/scripts/lotus.mjs) on the dark ground that
// workflow pads it with, and at the share of the side the Android launcher gives it, so both phones show one picture.
// Run from the repository with its dependencies installed, not from this folder's own npm install:
//
//   node _editor/ios-app/scripts/icons.mjs
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { iconOnGround, petals, PHONE_GROUND, PHONE_SHARE, toPng } from "../../../_site/site/scripts/lotus.mjs";

const LOGO = join(import.meta.dirname, "..", "assets", "logo.png");

// Opaque: App Store Connect refuses an app icon with an alpha channel, even one that is opaque everywhere.
await writeFile(LOGO, await toPng(iconOnGround(1024, petals(), PHONE_GROUND, PHONE_SHARE), { opaque: true }));
console.log("assets/logo.png  1024×1024");
