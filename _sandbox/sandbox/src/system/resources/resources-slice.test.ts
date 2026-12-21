import type { MemoryReading } from "@intentic/constants/memory-room";
import { budgetOn, memoryReading } from "../../agent/run/turn/turn-plan.testing.js";
import type { PerfFields } from "./perf.js";
import { filedAdmissions } from "./resources-slice.js";

/* Every admission leaves a `room.admit` span, whoever asked: the judge's own verdicts are resource-budget.test.ts's, and
 * what a heavy command's span carries is room-socket's. Here, only that an admission asked through the slice is filed
 * with how long it was held and why. */

interface Span {
    readonly op: string;
    readonly ms: number;
    readonly fields: PerfFields;
}

// A judge on a reading the test changes, held work looking again every few milliseconds, and the spans filed around it.
const filed = (reading: () => MemoryReading, waitDeadlineMs = 2_000) => {
    const spans: Span[] = [];
    return { budget: filedAdmissions(budgetOn(reading, { waitDeadlineMs }), { record: (op, ms, fields) => void spans.push({ op, ms, fields }) }), spans };
};

test("a turn admitted at once is filed with no wait", async () => {
    const { budget, spans } = filed(() => memoryReading(16, 4));
    expect(await budget.admit({ workload: "agentRuntime", attended: true, owner: "ada-1", actor: "ada" })).toEqual({ verdict: "run", waitedMs: 0 });
    expect(spans).toEqual([{ op: "room.admit", ms: 0, fields: { class: "agentRuntime", size: undefined, verdict: "run", waitedFor: undefined, conversation: "ada-1" } }]);
});

test("a turn nobody waits on, held until there is room, is filed with how long and what it waited for", async () => {
    let residentGib = 9.5;
    const { budget, spans } = filed(() => memoryReading(10, residentGib));
    const told: string[] = [];
    const held = budget.admit({ workload: "agentRuntime", attended: false, owner: "a-nightly-1", wait: { onShort: (diagnosis) => void told.push(diagnosis) } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(spans).toEqual([]);
    residentGib = 4;
    const admission = await held;
    expect(admission.verdict).toBe("run");
    expect(admission.waitedMs).toBeGreaterThan(0);
    // The caller's own telling still happens: a held child's card is written from it (child-room.ts).
    expect(told).toEqual(["Sandbox memory is low: 9.5 GiB of 10.0 GiB used"]);
    expect(spans).toEqual([
        {
            op: "room.admit",
            ms: admission.waitedMs,
            fields: { class: "agentRuntime", size: undefined, verdict: "run", waitedFor: "Sandbox memory is low: 9.5 GiB of 10.0 GiB used", conversation: "a-nightly-1" },
        },
    ]);
});

test("work turned away is filed with the reason it was given", async () => {
    const { budget, spans } = filed(() => memoryReading(10, 9.5), 20);
    const unheld = await budget.admit({ workload: "toolchain", attended: false });
    expect(unheld.verdict).toBe("wait");
    const refused = await budget.admit({ workload: "agentRuntime", attended: false, owner: "a-nightly-2", wait: {} });
    expect(refused.verdict).toBe("refuse");
    expect(spans.map(({ ms }) => ms > 0)).toEqual([false, true]);
    expect(spans.map(({ fields }) => fields)).toEqual([
        { class: "toolchain", size: undefined, verdict: "wait", waitedFor: "Sandbox memory is low: 9.5 GiB of 10.0 GiB used", conversation: undefined },
        { class: "agentRuntime", size: undefined, verdict: "refuse", waitedFor: "Sandbox memory is low: 9.5 GiB of 10.0 GiB used", conversation: "a-nightly-2" },
    ]);
});
