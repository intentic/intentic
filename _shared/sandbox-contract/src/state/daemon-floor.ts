import { compareVersions, DEV_VERSION, parseVersion } from "./versions.js";

// Below this floor, show the update page; above it, use hello route/shape fingerprints to negotiate individual features.
// Raise deliberately with a dated dependency reason and first supporting release. Across versions an explicit refusal
// naming what to update beats a silent fallback to a weaker proof or signature.
// 2026-10-15: 1.249.0 supplies heartbeat roster rev, avoiding a full agents refetch every two seconds on older streams.
// daemon-floor.test.ts checks that later frames remain additive.
export const OLDEST_SUPPORTED_DAEMON = `1.249.0`;

// The floor the next raise will set, announced ahead of it (2026-12-21): while it names a release, the editor tells the
// owner of a daemon below it that support is ending and to update, and the platform's admin digest counts the active
// sandboxes it would strand. Undefined while no raise is planned. Set it a couple of weeks before moving
// OLDEST_SUPPORTED_DAEMON to it, from the platform's `admin.versions` (how many active sandboxes run below it) and
// `_tools/scripts/release/compat-floor-plan.mjs` (which compat-tagged branches the raise retires); always newer than the floor.
// 2026-12-21: 1.437.0 (2026-12-03) is the first release whose contacts today's daemons take. Below it another sandbox is
// reached only over a link or a pass and a pairing (docs/architecture/links.md, account-routing.md), and the raise deletes
// both. Not 1.433.0, where contacts began: 1.433.0 to 1.436.0 speak s2s/1 alone, which every daemon since refuses by name.
export const NEXT_DAEMON_FLOOR: string | undefined = `1.437.0`;

// The version a hello's `build` names. The daemon's build id is `<version>:<newest mtime of its compiled tree>`
// (_sandbox/sandbox/src/version.ts `buildId`), and has been since 1.0.0. Undefined when there is no build, or its head is
// not a version.
export const daemonVersionOfBuild = (build: string | undefined): string | undefined => {
    const head = build?.split(`:`, 1)[0]?.trim();
    return head === undefined || head === `` || parseVersion(head) === undefined ? undefined : head;
};

// True only on evidence: a released version older than the floor. A daemon that names no version, one whose version
// does not parse, and a build from a checkout (0.0.0, which never checks for updates and has nothing to update to) are
// never too old.
export const daemonBelowFloor = (version: string | undefined, floor: string = OLDEST_SUPPORTED_DAEMON): boolean =>
    version !== undefined && version !== DEV_VERSION && parseVersion(version) !== undefined && compareVersions(version, floor) < 0;

// A daemon the planned raise would leave behind: one today's floor still serves that is older than NEXT_DAEMON_FLOOR,
// on the same evidence daemonBelowFloor asks for. Never while no raise is planned: `next` has no default, which would read
// an undefined one as the planned floor.
export const daemonSupportEnding = (
    version: string | undefined,
    next: string | undefined,
    floor: string = OLDEST_SUPPORTED_DAEMON,
): boolean => next !== undefined && !daemonBelowFloor(version, floor) && daemonBelowFloor(version, next);
