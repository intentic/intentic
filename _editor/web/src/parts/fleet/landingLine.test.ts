import "@intentic/testing/dom";
import { effectScope } from "vue";
import { clockOffset, resetSandboxClock } from "../../models/agent-status/sandboxClock";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { useLandingLine } from "./landingLine";

const NOW = 100_000;

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    resetSandboxClock();
});

afterEach(() => {
    resetSandboxClock();
    jest.useRealTimers();
});

// A card's "Landing…" counts from the daemon's own start, on the sandbox's clock, once the land outlasts a blip.
it.each<[string, FleetAgent[`status`], number | undefined, number, string]>([
    [`from when it began`, `landing`, 65_000, 0, `Applying… · 1m 5s`],
    [`on the sandbox's clock`, `landing`, 70_000, 60_000, `Applying… · 10s`],
    [`as the word alone for a blip`, `landing`, 2_000, 0, `Applying…`],
    [`as the word alone for a press the daemon has not answered`, `ready`, undefined, 0, `Applying…`],
    [`as the word alone for a start with no land`, `running`, 65_000, 0, `Applying…`],
])(`counts a land %s`, (_how, status, ago, offset, line) => {
    clockOffset.value = offset;
    const scope = effectScope();
    expect(scope.run(() => useLandingLine(() => ({ status, landingSince: ago === undefined ? undefined : NOW - ago })))?.value).toBe(line);
    scope.stop();
});
