import { HelloSchema, type SystemEvent, SystemEventSchema } from "../events/system-events.js";
import { InfoSchema } from "../schemas/system.js";
import { daemonBelowFloor, daemonSupportEnding, daemonVersionOfBuild, NEXT_DAEMON_FLOOR, OLDEST_SUPPORTED_DAEMON } from "./daemon-floor.js";
import { compareVersions, DEV_VERSION, parseVersion } from "./versions.js";

describe(`the oldest supported daemon`, () => {
    it(`is a released version, and a planned raise one newer than it`, () => {
        expect(OLDEST_SUPPORTED_DAEMON).not.toBe(DEV_VERSION);
        expect(parseVersion(OLDEST_SUPPORTED_DAEMON)?.prerelease).toEqual([]);
        if (NEXT_DAEMON_FLOOR !== undefined) {
            expect(parseVersion(NEXT_DAEMON_FLOOR)?.prerelease).toEqual([]);
            expect(compareVersions(NEXT_DAEMON_FLOOR, OLDEST_SUPPORTED_DAEMON)).toBeGreaterThan(0);
        }
    });

    it.each([
        [`1.337.0:1760000000000`, `1.337.0`],
        // A bare version, should the mtime ever go, still reads.
        [`1.249.0`, `1.249.0`],
        [undefined, undefined],
        [``, undefined],
        [`test`, undefined],
        [`:1760000000000`, undefined],
    ])(`reads the build id %s as version %s`, (build, version) => {
        expect(daemonVersionOfBuild(build)).toBe(version);
    });

    // A checkout's build has no update to take, and an unknown version is no evidence at all: neither is ever too old.
    it.each([
        // version, below a floor of 1.249.0, support ending at a planned 1.400.0
        [`1.200.0`, true, false],
        [`1.249.0`, false, true],
        [`1.300.0`, false, true],
        [`1.400.0`, false, false],
        [`2.0.0`, false, false],
        [DEV_VERSION, false, false],
        [`unknown`, false, false],
        [undefined, false, false],
    ])(`judges %s: too old %s, support ending %s`, (version, tooOld, ending) => {
        expect(daemonBelowFloor(version, `1.249.0`)).toBe(tooOld);
        expect(daemonSupportEnding(version, `1.400.0`, `1.249.0`)).toBe(ending);
        expect(daemonSupportEnding(version, undefined, `1.249.0`)).toBe(false);
    });
});

// The editor's nightly run against the released sandbox failed on it (2026-12-23).
it(`reads the empty /info a released daemon run without a name or an image answers`, () => {
    expect(InfoSchema.parse({})).toEqual({});
});

// WHAT KEEPS THE FLOOR HONEST. A daemon at the floor sends every /events frame with the fields it had then. A field
// made required since is one such a daemon leaves out, and the editor reads the gap as something gone wrong (a
// heartbeat with no `rev` re-reads the whole roster every two seconds). So the fields each frame requires are frozen
// here, every kind by name (the `satisfies` makes a kind left out a type error). Adding a frame kind is fine (an older
// daemon simply never sends it): add its required fields below. Making a field of an existing kind required is not:
// make it optional, or raise OLDEST_SUPPORTED_DAEMON to the first release that sends it, with a dated line saying why.
const REQUIRED_SINCE_FLOOR = {
    hello: [`kind`, `workspaceId`],
    heartbeat: [`kind`, `rev`],
    boot: [`kind`, `ready`, `startedAt`, `steps`],
    workspaceChanged: [`kind`, `paths`],
    treeChanged: [`dirs`, `from`, `generation`, `kind`],
    derivedChanged: [`kind`, `paths`],
    reposChanged: [`kind`, `repos`],
    refsChanged: [`kind`, `repos`],
    checkoutChanged: [`agent`, `kind`, `paths`],
    runtimeChanged: [`domains`, `kind`],
    presence: [`kind`, `users`],
    agents: [`agents`, `kind`, `rev`],
    agentsChanged: [`agents`, `kind`, `rev`, `since`],
    accountUsage: [`account`, `kind`, `provider`],
    providerRefusal: [`kind`, `provider`],
    // 2026-11-19, sent only to a connection that asks for it: a daemon at the floor never sends it at all.
    capacity: [`capacity`, `kind`],
} satisfies Record<SystemEvent[`kind`], readonly string[]>;

// What a frame of this kind cannot go without: every field a frame carrying nothing but its kind is refused for.
const requiredOf = (kind: string): string[] => {
    const parsed = SystemEventSchema.safeParse({ kind });
    const missing = parsed.success ? [] : parsed.error.issues.map((issue) => String(issue.path[0]));
    return [...new Set([`kind`, ...missing])].toSorted();
};

describe(`the /events frames a daemon at the floor sends`, () => {
    it(`require no field the floor did not send`, () => {
        for (const [kind, fields] of Object.entries(REQUIRED_SINCE_FLOOR)) {
            expect({ kind, required: requiredOf(kind) }).toEqual({ kind, required: [...fields] });
        }
    });

    // What the editor reads its verdict off: the route list, the fingerprints and the build that opens with the version.
    it(`keep the hello fields the editor gates on`, () => {
        expect(HelloSchema.keyof().options).toEqual(expect.arrayContaining([`routes`, `shapes`, `build`]));
    });
});
