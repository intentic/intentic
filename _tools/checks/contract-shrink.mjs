#!/usr/bin/env node
// Diffs the committed contract.lock.json against merge-base; a shrunk surface must be declared in the range (a type!:
// subject or Breaking-Note: trailer). A route's recorded access (`access:` entries) counts: any change to one is a
// shrink. Fails CI on a branch that shrinks it undeclared, and stands down on main itself, and in a linked worktree too,
// since landing carries work as patches and the declaration is the landing draft's job.
//
// And diffs the doors whose far end lags in the field (the machine agent, the phone app, the browser extension,
// runners, a sandbox's netd: lib/release-doors.mjs) against the LAST RELEASE, the newest vX.Y.Z tag this commit
// descends from: a copy of that release is out there whatever a commit says, so no declaration lets these through, only
// a retirement the far end's floor has reached. This half runs everywhere, worktrees included. The tag is read from
// the checkout, or, in a shallow clone that has none (CI's preflight), the newest one origin lists is fetched alone.
// INTENTIC_RELEASE_REF names another ref to compare with.
//
// Only these surfaces carry a promise across releases, with the extension API and UI kit (surface-guard.test.ts), the
// platform's ingress routes and stored data; every other @intentic package changes its API without a shim. A key
// renamed on the wire is sent and accepted under both names for at least one release, and a far end with no floor
// changes only compatibly: the old shape kept beside the new, a field made optional rather than removed.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { shrunkSurfaces } from "../constants/src/contract-shrink.mjs";
import { lastRelease, RELEASE_REF_ENV } from "./lib/last-release.mjs";
import { peerFloors } from "./lib/peer-floors.mjs";
import { doorEntries, LAGGING_DOORS, uncoveredShrinks } from "./lib/release-doors.mjs";
import { cannotMeasure, finish } from "./lib/report.mjs";
import { git, root } from "./lib/repo.mjs";

const LOCK_FILE = "_shared/sandbox-contract/contract.lock.json";
const RAW_JSON_ROUTES = "_shared/sandbox-contract/src/protocol/raw/raw-json-routes.ts";

const gitDir = git("rev-parse", "--absolute-git-dir")?.trim();
const gitCommonDir = git("rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
const conversation = gitDir !== undefined && gitCommonDir !== undefined && gitDir !== gitCommonDir;

const undeclaredBreaks = [];
if (!conversation && existsSync(join(root, LOCK_FILE))) {
    const head = git("rev-parse", "HEAD")?.trim();
    const mergeBase = (git("merge-base", "HEAD", "origin/main") ?? git("merge-base", "HEAD", "main"))?.trim();
    const baseLock = head !== undefined && mergeBase !== undefined && mergeBase !== head ? git("show", `${mergeBase}:${LOCK_FILE}`) : undefined;
    if (baseLock !== undefined) {
        const gone = shrunkSurfaces(JSON.parse(baseLock), JSON.parse(readFileSync(join(root, LOCK_FILE), "utf8")));
        const messages = git("log", "--format=%B", `${mergeBase}..HEAD`) ?? "";
        const declared = /^[a-z]+(\([^)]*\))?!:/m.test(messages) || /^Breaking-Note:/m.test(messages);
        if (gone.length > 0 && !declared) {
            // Pasteable remedy: the declaring commit must be on this checkout, not a branch landing cannot carry
            // forward.
            undeclaredBreaks.push(
                ...gone.slice(0, 10).map((path) => `${LOCK_FILE}: ${path}`),
                ...(gone.length > 10 ? [`…and ${gone.length - 10} more`] : []),
                `something users could rely on was removed or changed: declare it, or make the change compatible`,
                // An `access:METHOD /path.field` entry is a route's reach (sandbox-contract route-meta.ts `routeAccess`):
                // a lower floor or a new grant lets someone reach what they could not, so the note says who, and what.
                ...(gone.some((path) => path.startsWith("access:"))
                    ? [`an access: entry is who may reach that route: say in the note who can now reach it, or who no longer can`]
                    : []),
                `to declare it, run this ON THIS CHECKOUT (fill in the sentence) and push again:`,
                `    git commit --allow-empty -m 'feat!: declare the wire-contract removals in this range' ` +
                    `-m 'Breaking-Note: <what stops working and what to do instead, one plain sentence>'`,
            );
        }
    }
}

/* THE LAST RELEASE (lib/last-release.mjs). */

const laggingShrinks = [];
let releaseNote;
if (existsSync(join(root, LOCK_FILE))) {
    const release = lastRelease();
    const releaseLock = release === undefined ? undefined : git("show", `${release}:${LOCK_FILE}`);
    if (releaseLock === undefined) {
        releaseNote = `no release tag (vX.Y.Z) to read ${LOCK_FILE} at, locally or from origin`;
    } else {
        let floors;
        try {
            floors = peerFloors();
        } catch (error) {
            cannotMeasure(`contract-shrink: ${error.message}`);
        }
        const base = JSON.parse(releaseLock);
        const head = JSON.parse(readFileSync(join(root, LOCK_FILE), "utf8"));
        const at = (ref, path) => (ref === undefined ? (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined) : git("show", `${ref}:${path}`));
        const both = (path) => [at(release, path), at(undefined, path)].filter((text) => text !== undefined);
        const rawJsonTexts = both(RAW_JSON_ROUTES);
        for (const door of LAGGING_DOORS) {
            const entries = doorEntries(door, { moduleTexts: (door.modules ?? []).flatMap(both), rawJsonTexts, base, head });
            const goldens = (door.goldens ?? []).map((path) => [path, at(release, path), at(undefined, path)]);
            const gone = uncoveredShrinks({ door, base, head, entries, goldens, floors });
            laggingShrinks.push(...gone.slice(0, 10).map((path) => `${door.id}: ${path}`), ...(gone.length > 10 ? [`${door.id}: …and ${gone.length - 10} more`] : []));
        }
        if (laggingShrinks.length > 0) {
            laggingShrinks.push(
                `each of these is spoken by copies of ${release} already out there, which update on their own schedule: no commit message waives it`,
                `make the change compatible (keep the old shape beside the new, a field optional rather than gone), or retire it: give the far end a floor (_tools/checks/lib/peer-floors.mjs) and a RETIRED entry (lib/release-doors.mjs) the floor has reached`,
            );
        }
        releaseNote = `doors that lag in the field: nothing shrank against ${release}`;
    }
}

// Unmeasured rather than passed when CI could not find the release, so a lost tag is seen; locally it is a note.
if (laggingShrinks.length === 0 && undeclaredBreaks.length === 0 && releaseNote?.startsWith("no release") === true && process.env.CI !== undefined) {
    cannotMeasure(`contract-shrink: ${releaseNote}; set ${RELEASE_REF_ENV} or fetch the tags`);
}

finish(
    [
        ["The wire contract shrank without a declared breaking change", undeclaredBreaks],
        ["A door whose far end lags in the field shrank against the last release", laggingShrinks],
    ],
    [
        `wire contract: ${conversation ? "conversation worktree, the landing draft declares any shrink, and CI runs this gate again on what is pushed" : "nothing shrank undeclared against merge-base"}`,
        ...(releaseNote === undefined ? [] : [releaseNote]),
    ],
);
