import type { EngineStatus } from "../../desktopEngine";
import { nowOf, nowPress, othersKeepWsl, startupSwitchedOff } from "./background";

const OURS: EngineStatus = {
    engine: `intentic`,
    chosen: `intentic`,
    installed: true,
    running: true,
    version: `1`,
    active: true,
    held: false,
    distro: `intentic-engine`,
    dockerDesktop: false,
    ownEngine: true,
    preferred: null,
    gpu: false,
    bringYourOwn: false,
    canMove: false,
    offerMove: false,
    mode: `always`,
    hold: null,
    signIn: { by: `app`, disabledInWindows: false },
};
const now = (status: Partial<EngineStatus>, listening?: boolean, pressed: { starting?: boolean; toggling?: `stop` | `start` } = {}) =>
    nowOf({ status: { ...OURS, ...status }, listening, starting: false, toggling: undefined, ...pressed });

it(`reads what the engine is doing by a press here, then whether it answers, then the hold that keeps it down`, () => {
    expect(now({}, true, { toggling: `stop` })).toEqual({ kind: `stopping` });
    expect(now({ running: false }, false, { starting: true })).toEqual({ kind: `starting` });
    expect(now({ running: false, held: true, hold: `off` }, true)).toEqual({ kind: `running` });
    // Before the page has looked, ic's own word.
    expect([now({}), now({ running: false })]).toEqual([{ kind: `running` }, { kind: `down` }]);
    expect(now({ running: false, held: true, hold: `closed` }, false)).toEqual({ kind: `held`, hold: `closed` });
    // An ic from before kinds: a hold was a person's stop.
    expect(now({ running: false, held: true, hold: undefined }, false)).toEqual({ kind: `held`, hold: `stopped` });
});

it(`offers Stop while it runs and Start while it is down, bright only for an engine that went down by itself`, () => {
    expect(nowPress({ kind: `running` }, undefined)).toEqual({ verb: `stop`, tier: `boring` });
    expect(nowPress({ kind: `held`, hold: `stopped` }, undefined)).toEqual({ verb: `start`, tier: `boring` });
    expect(nowPress({ kind: `down` }, undefined)).toEqual({ verb: `start`, tier: `accent` });
    // The app's own start (the Docker card's) has no press here.
    expect(nowPress({ kind: `starting` }, undefined)).toBeUndefined();
});

it(`says what keeps WSL up only once the engine is down, and that Windows switched the start off only where it is meant to start`, () => {
    expect(othersKeepWsl({ kind: `down` }, [`archlinux`], null)).not.toBeUndefined();
    expect(othersKeepWsl({ kind: `running` }, [`archlinux`], null)).toBeUndefined();
    expect(othersKeepWsl({ kind: `down` }, [], null)).toBeUndefined();
    const disabled = { ...OURS, signIn: { by: `app` as const, disabledInWindows: true } };
    expect([startupSwitchedOff(disabled), startupSwitchedOff({ ...disabled, mode: `whenOpen` }), startupSwitchedOff(OURS)]).toEqual([true, false, false]);
});
