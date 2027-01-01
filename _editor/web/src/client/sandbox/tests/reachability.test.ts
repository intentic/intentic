import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { createReachabilityTelemetry } from "../reachability";

const sandbox = (hosted: SandboxSummary["hosted"]): SandboxSummary => sandboxSummary({ id: "box", hosted });

test("unreachable telemetry names the cause and is shared once per sandbox in a session", () => {
    const capture = jest.fn();
    const note = createReachabilityTelemetry(capture, { leaving: () => false, later: (run) => run() });
    const asleep = sandbox({ region: "iad", warm: false, state: "asleep" });
    note(asleep);
    note(asleep);
    note({ ...sandbox({ region: "iad", warm: false, state: "starting" }), id: "booting" });
    note({ ...sandbox(null), id: "local" });
    note({ ...sandbox({ region: "iad", warm: false, state: "awake" }), id: "down" });
    // (2026-10-29) One its own computer put to sleep, and one whose computer is off, are not outages either.
    note({ ...sandbox(null), id: "own-asleep", sleep: { heardAt: "2026-10-29T09:00:00.000Z", wakeable: true } });
    note({ ...sandbox(null), id: "own-offline", sleep: { heardAt: "2026-10-29T09:00:00.000Z", wakeable: false } });
    expect(capture.mock.calls).toEqual([
        ["sandbox_unreachable", { cause: "asleep", hosted: true }],
        ["sandbox_unreachable", { cause: "starting", hosted: true }],
        ["sandbox_unreachable", { cause: "down", hosted: false }],
        ["sandbox_unreachable", { cause: "down", hosted: true }],
        ["sandbox_unreachable", { cause: "asleep", hosted: false }],
        ["sandbox_unreachable", { cause: "machine-offline", hosted: false }],
    ]);
});

test("the open sandbox is reported only once it has not come back by itself, with how its connection failed", () => {
    const capture = jest.fn();
    const waiting: { readonly run: () => void; readonly ms: number }[] = [];
    const note = createReachabilityTelemetry(capture, { leaving: () => false, later: (run, ms) => waiting.push({ run, ms }) });
    let back = true;
    const open = { failure: "detached", back: () => back };
    note(sandbox(null), open);
    waiting.shift()?.run();
    expect(capture).not.toHaveBeenCalled();
    // The next time it stays away: its own report, after the same wait.
    back = false;
    note(sandbox(null), open);
    expect(waiting.map(({ ms }) => ms)).toEqual([10_000]);
    waiting.shift()?.run();
    expect(capture.mock.calls).toEqual([["sandbox_unreachable", { cause: "down", hosted: false, failure: "detached" }]]);
});

// In the week to 2026-10-27, 201 of 245 of these reports came from pages within 100 ms of leaving: the page cut its own
// requests, and each cut read like the sandbox going away.
test("a page on its way out reports nothing, however its failures arrive", () => {
    const capture = jest.fn();
    let leaving = true;
    const waiting: (() => void)[] = [];
    const note = createReachabilityTelemetry(capture, { leaving: () => leaving, later: (run) => waiting.push(run) });
    note(sandbox(null));
    expect(waiting).toHaveLength(0);
    // It starts leaving while the failure waits to count: dropped, and once the page turns out to stay, the box's next
    // failure is reported after all.
    leaving = false;
    note(sandbox(null));
    leaving = true;
    waiting.shift()?.();
    leaving = false;
    note(sandbox(null));
    waiting.shift()?.();
    expect(capture.mock.calls).toEqual([["sandbox_unreachable", { cause: "down", hosted: false }]]);
});
