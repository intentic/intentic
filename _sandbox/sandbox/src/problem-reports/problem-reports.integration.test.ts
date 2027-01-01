import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SandboxTrouble, SandboxTroublesSchema } from "@intentic/api-contract/ingress";
import type { DomainEventMap } from "../seams/domain-events.js";
import { markSent, noteProblem, problemReportsDocument, unsentProblems } from "./problem-journal.js";
import { createProblemReports } from "./problem-reports.js";

// What the platform is told of a run that failed, and when: real files in a temp history root, the passes driven by hand.

type Settled = DomainEventMap["run.settled"];
const PERSON = { kind: "person", email: "ada@example.com" } as const;
const failed = (change: Partial<Settled> = {}): Settled => ({
    conversationId: "c1",
    run: "r1",
    actor: PERSON.email,
    speaker: PERSON,
    failure: "bwrap failed in /work/acme-payroll",
    code: "workspace-broken",
    ranOn: { provider: "claude", harness: "native" },
    closing: "",
    ...change,
});
const well = (change: Partial<Settled> = {}): Settled => {
    const { failure: _failure, code: _code, ...rest } = failed();
    return { ...rest, failure: undefined, ...change };
};

const box = () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "problem-reports-"));
    const sent: SandboxTrouble[][] = [];
    const state = { allowed: true, registered: true, answer: "taken" as "taken" | "dropped" | "retry" };
    const reports = createProblemReports({
        historyRoot,
        allowed: async () => state.allowed,
        registered: () => state.registered,
        deliver: async (troubles) => {
            // What the platform would refuse never leaves here.
            sent.push(SandboxTroublesSchema.parse({ troubles }).troubles);
            return state.answer;
        },
        failed: (error) => {
            throw error;
        },
    });
    return { historyRoot, sent, state, reports, onDisk: () => readFileSync(join(historyRoot, problemReportsDocument.path), "utf8") };
};

test("a failed turn of a person's is told once, by its code and what it ran on", async () => {
    const { reports, sent } = box();
    await reports.settled(failed());
    await reports.passes.run();
    await reports.passes.run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject([{ kind: "turn", code: "workspace-broken", provider: "claude", runtime: "claude-code", count: 1 }]);
});

test("nothing of a person's is sent or written down: a failure with no code goes as known words, an endpoint of their own as other", async () => {
    const { reports, sent, onDisk } = box();
    await reports.settled(failed({ code: undefined as never, failure: "ENOENT: no such file '/work/acme-payroll/ada.csv'", ranOn: { provider: "endpoint/acme-gpu", harness: "native" } }));
    await reports.passes.run();
    expect(sent[0]).toMatchObject([{ code: "uncoded", words: "ENOENT no such file *", provider: "other" }]);
    for (const own of ["acme", "ada", "c1"]) {
        expect(`${JSON.stringify(sent)}${onDisk()}`).not.toContain(own);
    }
});

test("the same problem again is one row with a higher count, sent again", async () => {
    const { reports, sent } = box();
    await reports.settled(failed());
    await reports.passes.run();
    await reports.settled(failed({ conversationId: "c2" }));
    await reports.passes.run();
    expect(sent.map((report) => report.map(({ count }) => count))).toEqual([[1], [2]]);
    expect(sent[1]?.[0]?.id).toBe(sent[0]?.[0]?.id);
});

test("a turn that finishes well afterwards says the person got past it, and another failure takes that back", async () => {
    const { reports, sent } = box();
    await reports.settled(failed());
    await reports.settled(well({ speaker: { kind: "sandbox", source: "automation:a1" } }));
    await reports.settled(well({ stopped: true }));
    await reports.passes.run();
    expect(sent.at(-1)?.[0]?.pastAt).toBeUndefined();
    await reports.settled(well());
    await reports.passes.run();
    expect(sent.at(-1)?.[0]?.pastAt).toEqual(expect.any(Number));
    await reports.settled(failed());
    await reports.passes.run();
    expect(sent.at(-1)?.[0]).toMatchObject({ count: 2 });
    expect(sent.at(-1)?.[0]?.pastAt).toBeUndefined();
});

test("a turn the sandbox sends again by itself is not a failure yet, and a subagent's or an automation's is one only when it is ours", async () => {
    const { reports, sent } = box();
    await reports.settled(failed({ rerun: {} }));
    await reports.settled(failed({ speaker: { kind: "agent", conversationId: "parent" }, code: "rate_limit" }));
    await reports.passes.run();
    expect(sent).toEqual([]);
    await reports.settled(failed({ speaker: { kind: "sandbox", source: "automation:a1" } }));
    await reports.passes.run();
    expect(sent[0]).toMatchObject([{ code: "workspace-broken" }]);
});

test("a platform that is down or does not know this sandbox yet is told once it is back; one that refuses is not asked again", async () => {
    const { reports, sent, state } = box();
    state.registered = false;
    await reports.settled(failed());
    await reports.passes.run();
    expect(sent).toEqual([]);
    state.registered = true;
    state.answer = "retry";
    await reports.passes.run();
    state.answer = "taken";
    await reports.passes.run();
    await reports.passes.run();
    expect(sent).toHaveLength(2);
    state.answer = "dropped";
    await reports.settled(failed({ code: "workspace-setup" }));
    await reports.passes.run();
    await reports.passes.run();
    expect(sent).toHaveLength(3);
});

test("with problemReports off nothing is written down, and what was waiting is forgotten", async () => {
    const { reports, sent, state, historyRoot } = box();
    state.registered = false;
    await reports.settled(failed());
    state.allowed = false;
    await reports.passes.run();
    await reports.settled(failed({ code: "workspace-setup" }));
    state.allowed = true;
    state.registered = true;
    await reports.passes.run();
    expect(sent).toEqual([]);
    expect(await unsentProblems(historyRoot)).toEqual([]);
});

test("a problem that happens again while its report is on the way is still owed", async () => {
    const { historyRoot } = box();
    const problem = { kind: "turn", code: "workspace-broken", version: "1.480.0" };
    await noteProblem(historyRoot, problem, 1_000);
    const going = await unsentProblems(historyRoot);
    await noteProblem(historyRoot, problem, 2_000);
    await markSent(historyRoot, going);
    expect(await unsentProblems(historyRoot)).toMatchObject([{ count: 2, firstAt: 1_000, lastAt: 2_000 }]);
});
