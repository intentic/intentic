import type { IcEvent } from "@intentic/sandbox-run/ic-events";
import { isMarker, progressOf, requirementOf } from "./desktop";

// What a real failed Windows install (no WSL2, no Docker, no docker-users, no running engine) said it needed, read.
const asked = (id: string, over: Record<string, unknown> = {}): IcEvent => ({
    event: `requirement`,
    id,
    action: `fixElevated`,
    title: `Title`,
    problem: `what is wrong`,
    remedy: `what fixes it`,
    detail: null,
    admin: false,
    ours: true,
    ...over,
});

it(`reads a requirement, its long form only where it has one, and one an older script named by id alone`, () => {
    const requirement = { id: `wsl`, action: `fixElevated` as const, title: `Title`, problem: `what is wrong`, remedy: `what fixes it` };
    // `"detail":null` means no long form; it must not render as the string "null".
    expect(requirementOf(asked(`wsl`))).toEqual(requirement);
    expect(requirementOf(asked(`wsl`, { detail: `1. Restart` }))).toEqual({ ...requirement, detail: `1. Restart` });
    expect(requirementOf(asked(`x`, { title: ``, action: `` }))).toMatchObject({ title: `x`, action: `user` });
});

it(`keeps in the log every event the card cannot key or draw`, () => {
    const going = (id: string, state: string): IcEvent => ({ event: `requirementState`, id, state, detail: null });
    expect([asked(`x`), going(`x`, `running`)].map(isMarker)).toEqual([true, true]);
    for (const event of [undefined, asked(``), going(``, `running`), going(`x`, `sideways`), { event: `step`, phase: `preflight`, said: `` } as const]) {
        expect(isMarker(event)).toBe(false);
    }
});

it(`reads how a requirement is going, and ignores a bar past its end or a wait nobody defined`, () => {
    const row = { id: `x`, state: `running`, detail: null };
    expect(progressOf({ ...row, detail: `212 of 598 MB`, percent: 35, needs: `you` })).toEqual({
        id: `x`,
        state: `running`,
        detail: `212 of 598 MB`,
        percent: 35,
        needsYou: true,
    });
    expect(progressOf({ ...row, percent: 140, needs: `them` })).toEqual({ id: `x`, state: `running`, percent: 100 });
});
