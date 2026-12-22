import type { IcEvent, Requirement, RequirementState } from "@intentic/sandbox-run/ic-events";
import { isMarker, progressOf, requirementOf } from "./desktop";

// What a real failed Windows install (no WSL2, no Docker, no docker-users, no running engine) said it needed.
const asked = (id: string, action: string, over: Partial<Requirement> = {}): IcEvent => ({
    event: `requirement`,
    id,
    action,
    title: `Title of ${id}`,
    problem: `what is wrong`,
    remedy: `what fixes it`,
    detail: null,
    admin: false,
    ours: true,
    ...over,
});
const said = (id: string, state: string, over: Partial<RequirementState> = {}): RequirementState => ({ id, state, detail: null, ...over });
const going = (id: string, state: string): IcEvent => ({ event: `requirementState`, ...said(id, state) });

describe(`what a run says this computer needs`, () => {
    it(`is a requirement, keyed by its id, its long form only where it has one`, () => {
        const requirement = { id: `wsl-features`, action: `fixElevated` as const, title: `Title of wsl-features`, problem: `what is wrong`, remedy: `what fixes it` };
        // `"detail":null` means no long form; it must not render as the string "null".
        expect(requirementOf(asked(`wsl-features`, `fixElevated`))).toEqual(requirement);
        expect(requirementOf(asked(`wsl-features`, `fixElevated`, { detail: `1. Restart` }))).toEqual({ ...requirement, detail: `1. Restart` });
        // One an older script named by id alone.
        expect(requirementOf(asked(`x`, ``, { title: `` }))).toMatchObject({ title: `x`, action: `user` });
    });

    it(`is the card's to draw and never a line of the log, unless it cannot be keyed or drawn`, () => {
        expect([asked(`x`, `fix`), going(`x`, `running`)].map(isMarker)).toEqual([true, true]);
        for (const event of [undefined, asked(``, `fix`), going(``, `running`), going(`x`, `sideways`), { event: `step`, phase: `preflight`, said: `` } as const]) {
            expect(isMarker(event)).toBe(false);
        }
    });
});

describe(`how one requirement is going`, () => {
    it(`reads a row's state, the measurement under it, the bar to fill and whether the wait is on the person`, () => {
        const row = (id: string, state: string, over?: Partial<RequirementState>) => progressOf(said(id, state, over));
        expect(row(`docker-desktop`, `running`, { detail: `212 of 598 MB`, percent: 35 })).toEqual({
            id: `docker-desktop`,
            state: `running`,
            detail: `212 of 598 MB`,
            percent: 35,
        });
        expect(row(`wsl-features`, `done`)).toEqual({ id: `wsl-features`, state: `done` });
        expect(row(`docker-desktop`, `running`, { needs: `you` })?.needsYou).toBe(true);
        // Anything else in those fields is ignored rather than drawn: a bar past its end, a needs nobody defined.
        expect(row(`x`, `running`, { percent: 140, needs: `them` })).toEqual({ id: `x`, state: `running`, percent: 100 });
    });
});
