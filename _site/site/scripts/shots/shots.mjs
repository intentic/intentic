// EVERY PICTURE OF THE APP ON THE SITE, IN THE README AND IN THE PRESS KIT, from one command. The nightly pipeline runs it and commits what
// changed (.github/workflows/nightly.yml, `shots`), so by hand it is for a new picture or a new look.
//
//   pnpm -C _site/site shots                      every picture, from a demo it starts and stops itself
//   pnpm -C _site/site shots board hero           the README's board and hero only
//   pnpm -C _site/site shots stage-run --look paper   one of the site's, in a look the site does not wear now
//   --force writes a picture even when nothing in it visibly changed; DEMO_URL=http://127.0.0.1:47146/demo uses a demo
//   already running.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot } from "@intentic/constants/node";
import sharp from "sharp";
import { worn } from "../look.mjs";
import { takeAll } from "./camera.mjs";
import { APP_LOOK, KIT_SHOTS, LOOKS, README_SHOTS, SITE_SHOTS } from "./catalogue.mjs";
import { compose, SCENES } from "./compose.mjs";
import { openDemo } from "./demo.mjs";
import { keep } from "./keep.mjs";

const REPO = repoRoot(import.meta.url);
const SITE_DIR = join(REPO, "_site/site/src/assets/product");
const README_DIR = join(REPO, "docs/marketing/readme");
const KIT_DIR = join(REPO, "docs/marketing/press-kit");
// A PNG weighs many times the README's WebP and stays in the history for good, and a listing takes the kit once, by hand: it
// is written again only when a fiftieth of the picture is another.
const KIT_SHARE = 0.02;

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { look: { type: "string", multiple: true }, force: { type: "boolean", default: false } },
});

const looks = values.look ?? worn.map(({ look }) => look);
const known = [...SITE_SHOTS, ...KIT_SHOTS, ...SCENES].map((each) => each.name);
const strange = [
    ...looks.filter((look) => LOOKS[look] === undefined).map((look) => `look "${look}" (there are ${Object.keys(LOOKS).join(", ")})`),
    ...positionals
        .filter((name) => !known.includes(name))
        .map((name) => `picture "${name}" (there are ${known.join(", ")})`),
];
if (strange.length > 0) {
    console.error(`No ${strange.join("; no ")}`);
    process.exit(2);
}

const asked = (each) => positionals.length === 0 || positionals.includes(each.name);
const scenes = SCENES.filter(asked);
const photographs = new Set(scenes.flatMap((scene) => scene.of));
const wanted = [
    ...looks.flatMap((look) => SITE_SHOTS.filter(asked).map((shot) => ({ shot, look, target: join(SITE_DIR, look, `${shot.name}.webp`) }))),
    ...README_SHOTS.filter((shot) => photographs.has(shot.name)).map((shot) => ({ shot, look: APP_LOOK })),
    ...KIT_SHOTS.filter(asked).map((shot) => ({ shot, look: APP_LOOK, target: join(KIT_DIR, `${shot.name}.png`) })),
];

const written = [];
const failed = [];
const settle = async (name, image, target) => {
    const wrote = await keep(image, target, { force: values.force, ...(target.startsWith(KIT_DIR) ? { share: KIT_SHARE } : {}) });
    console.log(`  ${wrote ? "wrote" : "same "} ${name}`);
    if (wrote) {
        written.push(name);
    }
};

const raw = new Map();
if (wanted.length > 0) {
    const demo = await openDemo();
    try {
        await takeAll({
            demoUrl: demo.url,
            wanted,
            done: async ({ shot, look, target, png, error }) => {
                if (error !== undefined) {
                    failed.push(shot.name);
                    console.error(`  FAILED ${shot.name} (${look}): ${error.message}`);
                } else if (target === undefined) {
                    raw.set(shot.name, png);
                    console.log(`  took  ${shot.name}`);
                } else {
                    const image = shot.size === undefined ? png : await sharp(png).resize(shot.size).png().toBuffer();
                    await settle(target.startsWith(KIT_DIR) ? `kit ${shot.name}` : `site ${look}/${shot.name}`, image, target);
                }
            },
        });
    } finally {
        demo.stop();
    }
}
// A README picture whose photograph failed keeps the one it has.
await compose({
    scenes: scenes.filter((scene) => scene.of.every((name) => raw.has(name))),
    raw,
    done: (scene, image) => settle(`${scene.kit === true ? "kit" : "readme"} ${scene.name}`, image, join(scene.kit === true ? KIT_DIR : README_DIR, `${scene.name}.${scene.format ?? "webp"}`)),
});

console.log(`${written.length} of ${wanted.filter(({ target }) => target !== undefined).length + scenes.length} pictures changed${failed.length === 0 ? "" : `; failed: ${failed.join(", ")}`}`);
process.exitCode = failed.length === 0 ? 0 : 1;
