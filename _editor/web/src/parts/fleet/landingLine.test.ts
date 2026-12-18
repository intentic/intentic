import "@intentic/testing/dom";
import { effectScope } from "vue";
import { clockOffset, resetSandboxClock } from "../../models/agent-status/sandboxClock";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { useLandingLine } from "./landingLine";

// A card's "Landing…" says how long the land has run once it outlasts a blip, counted from the daemon's own start on the
// sandbox's clock; with no start to count from it says the word alone.

const NOW = 100_000;
const lineOf = (agent: Pick<FleetAgent, "status" | "landingSince">): string => {
    const scope = effectScope();
    const line = scope.run(() => useLandingLine(() => agent));
    const text = line?.value ?? ``;
    scope.stop();
    return text;
};

beforeEach(() => {
    localStorage.clear();
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    resetSandboxClock();
});

afterEach(() => {
    resetSandboxClock();
    jest.useRealTimers();
});

describe(`a card's Landing line`, () => {
    it(`says how long the land has run, from when it began`, () => {
        expect(lineOf({ status: `landing`, landingSince: NOW - 65_000 })).toBe(`Landing… · 1m 5s`);
    });

    it(`counts the sandbox's instant on the sandbox's clock`, () => {
        clockOffset.value = 60_000;
        expect(lineOf({ status: `landing`, landingSince: NOW - 70_000 })).toBe(`Landing… · 10s`);
    });

    it(`says the word alone for a blip, for a press the daemon has not answered, and for a start with no land`, () => {
        expect(lineOf({ status: `landing`, landingSince: NOW - 2_000 })).toBe(`Landing…`);
        expect(lineOf({ status: `ready`, landingSince: undefined })).toBe(`Landing…`);
        expect(lineOf({ status: `running`, landingSince: NOW - 65_000 })).toBe(`Landing…`);
    });
});
