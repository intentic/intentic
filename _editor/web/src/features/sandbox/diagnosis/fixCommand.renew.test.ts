import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, ref } from "vue";
import { type MintFixCode, useFixCode } from "./fixCommand";

// How the panel's fix code is minted and renewed (useFixCode): once while it shows, again a minute before it lapses, and
// never on a deadline nobody can read. The platform's mint is handed in as a fake (useFixCode's seam); the clock is fake.

const fixCodeCall = jest.fn<MintFixCode>();

const MINUTE_MS = 60_000;

// One panel showing the code for `sandboxId`; the module keeps minted codes by sandbox, so each case names its own.
const showing = (sandboxId: string) => {
    const scope = effectScope();
    const code = scope.run(() => useFixCode(ref(sandboxId), ref(true), fixCodeCall));
    if (code === undefined) {
        throw new Error(`the scope ran nothing`);
    }
    return { code, close: () => scope.stop() };
};

beforeEach(() => {
    jest.useFakeTimers();
    fixCodeCall.mockReset();
    jest.spyOn(console, `warn`).mockImplementation(() => undefined);
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

it(`reads a deadline that does not parse as lapsed: no code handed out, and no renewal spinning on it`, async () => {
    fixCodeCall.mockResolvedValue({ code: `Q7XK2M9PLT4`, expiresAt: `not a date` });
    const panel = showing(`sandbox-malformed`);

    await advanceTimersByTimeAsync(10 * MINUTE_MS);

    expect([panel.code.value, fixCodeCall.mock.calls.length]).toEqual([undefined, 1]);
    panel.close();
});

it(`renews a code a minute before it lapses, and not before`, async () => {
    const lapses = (fromNow: number): string => new Date(Date.now() + fromNow).toISOString();
    fixCodeCall.mockResolvedValueOnce({ code: `FIRST000001`, expiresAt: lapses(10 * MINUTE_MS) });
    const panel = showing(`sandbox-renewing`);
    await advanceTimersByTimeAsync(0);
    fixCodeCall.mockResolvedValueOnce({ code: `SECOND00002`, expiresAt: lapses(19 * MINUTE_MS) });

    await advanceTimersByTimeAsync(9 * MINUTE_MS - 1);
    const before = [panel.code.value, fixCodeCall.mock.calls.length];
    await advanceTimersByTimeAsync(1);

    expect([before, [panel.code.value, fixCodeCall.mock.calls.length]]).toEqual([
        [`FIRST000001`, 1],
        [`SECOND00002`, 2],
    ]);
    panel.close();
});

// setTimeout fires at once past its 32-bit ceiling, which would have renewed a code good for months in a hot loop.
it(`waits out a far deadline in stretches rather than renewing at once`, async () => {
    fixCodeCall.mockResolvedValue({ code: `FARAWAY0001`, expiresAt: new Date(Date.now() + 365 * 24 * 60 * MINUTE_MS).toISOString() });
    const arms = jest.spyOn(globalThis, `setTimeout`);
    const panel = showing(`sandbox-far`);

    await advanceTimersByTimeAsync(MINUTE_MS);

    // The renewals armed: longer than the minute waited, which the stepping's own fences never are.
    const renewals = arms.mock.calls.filter(([, ms]) => (ms ?? 0) > MINUTE_MS).length;
    expect([panel.code.value, fixCodeCall.mock.calls.length, renewals]).toEqual([`FARAWAY0001`, 1, 1]);
    panel.close();
});
