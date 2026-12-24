// A fallback kept for an older far end is tagged `compat(<peer><<x.y.z>): <why>`, and this fails a tag whose version is
// at or below that peer's floor (the branch is dead: delete it), one naming a peer with no floor, and one that does not
// parse. So raising a floor lists every branch it retired. Floors are read from their constants (lib/peer-floors.mjs);
// a line is read by lib/compat-tags.mjs. The version is found in git (`git log -S` for the route or field, then `git
// tag --contains`), never guessed: a branch whose release cannot be found stays untagged, which beats one tagged wrong.
// An editor branch kept for an older daemon that carries no tag at all is compat-untagged.mjs's.
import { tagFindings } from "./lib/compat-tags.mjs";
import { peerFloors } from "./lib/peer-floors.mjs";
import { perTree } from "./lib/tree.mjs";

// Source a fallback can live in. This check's own files, compat-untagged's and the floor planner's spell example tags, which a raised floor would read as dead.
const SOURCE = /\.(?:ts|mts|cts|js|mjs|cjs|vue|rs|blood|kt|swift|sh)$/u;
const OWN = new Set([
    "_tools/checks/compat-tags.mjs",
    "_tools/checks/compat-tags.test.mjs",
    "_tools/checks/compat-untagged.mjs",
    "_tools/checks/lib/compat-tags.mjs",
    "_tools/scripts/release/compat-floor-plan.mjs",
]);

const floorsOf = perTree((tree) => peerFloors(tree.read));

export const rules = [
    {
        id: "compat-tags",
        subjects: (path) => SOURCE.test(path) && !OWN.has(path),
        allow: false,
        // A floor raised in another file is what retires a tag here.
        crossFile: true,
        find: (text, _path, { tree }) =>
            text.includes("compat(") ? tagFindings(text, floorsOf(tree)).map(({ line, tag, problem }) => ({ line, why: `${tag}: ${problem}` })) : [],
        heading: "Compat tags that are dead, unknown or malformed",
    },
];
