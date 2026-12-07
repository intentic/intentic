import { sandboxSummary } from "../../../testing/sandboxSummary";
import { fadedPresence, presenceOf } from "./sandboxPresence";

// A dimmed tile used to mean "its last read failed", so a sandbox asleep, which opens at a press, looked as broken as one
// that was, and the OS bar's dimming already said where the screen is. The dot says awake; asleep wears nothing.

const own = sandboxSummary({ id: `own` });
const sleeping = sandboxSummary({ id: `own`, sleep: { heardAt: `2026-12-07T10:00:00.000Z`, wakeable: true } });
const offline = sandboxSummary({ id: `own`, sleep: { heardAt: `2026-12-07T08:00:00.000Z`, wakeable: false } });
const hosted = (state: `awake` | `asleep` | `starting`) => sandboxSummary({ id: `cloud`, hosted: { region: `iad`, warm: true, state } });

describe(`presenceOf`, () => {
    it(`says awake for one whose last read answered, and working while its agents work`, () => {
        expect(presenceOf(own, { unreachable: false })).toBe(`awake`);
        expect(presenceOf(own, { unreachable: false, working: 0 })).toBe(`awake`);
        expect(presenceOf(own, { unreachable: false, working: 2 })).toBe(`working`);
    });

    it(`takes an answer over a list that still says it sleeps`, () => {
        expect(presenceOf(sleeping, { unreachable: false })).toBe(`awake`);
        expect(presenceOf(hosted(`asleep`), { unreachable: false, working: 1 })).toBe(`working`);
    });

    it(`says asleep, not broken, for a sleeper whose reads fail, and away for one whose computer is off`, () => {
        expect(presenceOf(sleeping, { unreachable: true })).toBe(`asleep`);
        expect(presenceOf(hosted(`asleep`), undefined)).toBe(`asleep`);
        expect(presenceOf(offline, { unreachable: true })).toBe(`away`);
    });

    it(`keeps the fault for one that should be up and is silent, and says nothing before anything is read`, () => {
        expect(presenceOf(own, { unreachable: true })).toBe(`fault`);
        expect(presenceOf(hosted(`starting`), { unreachable: true })).toBe(`starting`);
        expect(presenceOf(own, undefined)).toBe(`unknown`);
    });

    it(`does not count agents from a read that failed`, () => {
        expect(presenceOf(sleeping, { unreachable: true, working: 3 })).toBe(`asleep`);
    });
});

describe(`fadedPresence`, () => {
    it(`fades only what cannot be reached now`, () => {
        const all = [`working`, `awake`, `starting`, `asleep`, `away`, `fault`, `unknown`] as const;
        expect(all.filter((presence) => fadedPresence(presence))).toEqual([`away`, `fault`]);
        expect(fadedPresence(undefined)).toBe(false);
    });
});
