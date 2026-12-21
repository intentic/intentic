import { within } from "@intentic/base/async";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import { e2eTier } from "@intentic/testing/e2e";
import { requires } from "@intentic/testing/requires";
import { stallGuarded } from "../runtimes/decorators/stall-guard.js";
import * as watchdog from "../runtimes/decorators/turn-watchdog.js";
import { stallWindow } from "./runtime-conformance/composed.testing.js";
import type { RuntimeRow, Scenario, ScenarioId, Uncovered } from "./runtime-conformance/kit.testing.js";
import { RUNTIMES } from "./runtime-conformance/runtimes.testing.js";
import { AXES, INVARIANTS, NEEDS } from "./runtime-conformance/capability-scenarios.testing.js";

// Every runtime's capability record, held to what its real CLI does against a scripted model: each scenario of the table
// (runtime-conformance/capability-scenarios.testing.ts) runs against each row of the runtime table (runtimes.testing.ts), expecting
// what that row's record claims. A claim a row is known to break runs as an expected failure naming what is wrong, and
// fails once it is fixed; a runtime the suite cannot drive, and an axis no scenario checks, are listed as skipped with the
// reason. Gated with the other wire suites (INTENTIC_E2E_PROVIDERS); a CLI missing here stands down, and fails on CI.

const tier = e2eTier("runtime capability conformance", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

// The stall scenario exercises the provider's watchdog after its model request arrives. Hold its clock through CLI
// startup, with a separate bound in case the CLI never reaches the model.
const STALL_STARTUP_BUDGET_MS = 90_000;
// Capture the original exports before the mocks rebind these imports.
const productionStallGuard = stallGuarded;
const productionWatchdog = { ...watchdog };
jest.doMock("../runtimes/decorators/stall-guard.js", () => ({
    stallGuarded: (...[request, run, options]: Parameters<typeof stallGuarded>) => {
        const window = stallWindow.current;
        return productionStallGuard(request, run, window === undefined ? options : { ...options, silenceMs: window.ms });
    },
}));
jest.doMock("../runtimes/decorators/turn-watchdog.js", () => ({
    ...productionWatchdog,
    turnWatchdog: (timeouts: watchdog.TurnTimeouts): watchdog.TurnWatchdog => {
        const clock = productionWatchdog.turnWatchdog(timeouts);
        const window = stallWindow.current;
        if (window !== undefined && timeouts.inactivityMs === window.ms) {
            const release = clock.hold();
            void within(window.firstRequest, STALL_STARTUP_BUDGET_MS, undefined, { unref: true }).then(release);
        }
        return clock;
    },
}));
// The harness planner hands back the loop the Claude provider composed.
jest.doMock("../agent/run/harness/harness-plan.js", () => ({
    planHarnessTurn: async (services: { readonly agent: unknown }) => services.agent,
}));

// A hang bound on one scenario, several real turns each with a CLI's start: far above the slowest (OpenCode waits out
// its own backoff on a rate limit, about seventy seconds), never a measure of how long one takes.
const SCENARIO_BUDGET_MS = 300_000;

const SCENARIOS: readonly (readonly [ScenarioId, Scenario | Uncovered])[] = [...Object.entries(INVARIANTS), ...Object.entries(AXES)].map(
    // SAFETY: the keys of INVARIANTS and AXES are exactly the ScenarioId union's members.
    ([id, entry]) => [id as ScenarioId, entry],
);

const claimOf = (entry: Scenario | Uncovered, capabilities: AgentCapabilities): string =>
    "uncovered" in entry ? `not covered here: ${entry.uncovered}` : entry.claim(capabilities);

// Registered under a name the test linter does not read as a test with no assertion: a skipped entry has no body.
// allow(skip-if-requires): a listing, not a machine's stand-down: a runtime the suite cannot drive, an axis no scenario checks, a claim that does not apply; requires() would fail these on CI, where nothing is missing.
const listSkipped = test.skipIf(true);
const nothing = (): void => {};

const registerRow = (row: RuntimeRow): void => {
    const { capabilities, driver } = row;
    if ("undriven" in driver) {
        for (const [id, entry] of SCENARIOS) {
            listSkipped(`${id}: ${claimOf(entry, capabilities)} (not driven: ${driver.undriven})`, nothing);
        }
        return;
    }
    const machine = requires(driver.needs.met, driver.needs.what);
    if (machine.runs) {
        beforeAll(async () => driver.start?.(), SCENARIO_BUDGET_MS);
        afterAll(async () => driver.stop?.());
    }
    for (const [id, entry] of SCENARIOS) {
        if ("uncovered" in entry) {
            listSkipped(`${id}: ${claimOf(entry, capabilities)}`, nothing);
            continue;
        }
        const inapplicable = entry.inapplicable?.(capabilities);
        if (inapplicable !== undefined) {
            listSkipped(`${id}: ${inapplicable}`, nothing);
            continue;
        }
        const need = Object.entries(NEEDS).find(([needer]) => needer === id)?.[1];
        const extra = need === undefined ? machine : requires(need.met, need.what, { absentOnCi: "bin/tmux-run is the sandbox image's own, and ci-base installs tmux alone" });
        const mismatch = row.mismatches?.[id];
        const title = extra.title(machine.title(`${id}: ${entry.claim(capabilities)}${mismatch === undefined ? "" : ` (pinned mismatch: ${mismatch})`}`));
        if (!machine.runs || !extra.runs) {
            listSkipped(title, nothing);
            continue;
        }
        (mismatch === undefined ? test : test.failing)(title, async () => entry.run(driver, capabilities), SCENARIO_BUDGET_MS);
    }
};

describe.skipIf(!tier.runs)(tier.title, () => {
    describe.each(Object.entries(RUNTIMES))("%s", (_runtime, row) => {
        registerRow(row);
    });
});
