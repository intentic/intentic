import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { childVerification, forgetChild, noteChildWork, resetChildVerification, settledChildVerification, stampChildVerification } from "../child-verification.js";
import { openSpawnedChild } from "../subagents.js";
import { TURN_SHELL_EDITS } from "../../tools/agent-shell-edits.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";

// What a child's frames prove of its work, in the shapes every adapter normalizes to, so a case here holds for any provider.

const actors = memoryFleet().conversations;

beforeEach(() => {
    resetChildVerification(actors);
    actors.holdings(TURN_SHELL_EDITS).clear();
});

type Call = Extract<AgentEvent, { kind: "tool_call" }>;
type Work = (child: string) => void;
let calls = 0;
const edit =
    (path: string, over: Partial<Call> = {}): Work =>
    (child) =>
        noteChildWork(actors, { kind: "tool_call", id: `edit-${++calls}`, name: "Edit", category: "edit", status: "completed", locations: [{ path }], ...over }, child);
// The result names no child: it is its call's.
const shell =
    (command: string, text: string, status: "completed" | "failed" = "completed"): Work =>
    (child) => {
        const id = `shell-${++calls}`;
        noteChildWork(actors, { kind: "tool_call", id, name: "Bash", category: "execute", status: "in_progress", target: command }, child);
        noteChildWork(actors, { kind: "tool_call_update", id, status, content: [{ type: "text", text }] }, undefined);
    };
const failedEdit: Work = (child) => {
    edit("src/parser.ts", { id: "refused", status: "in_progress" })(child);
    noteChildWork(actors, { kind: "tool_call_update", id: "refused", status: "failed" }, undefined);
};
const PASSED = "2 passed\n--- [exit 0, 3s]";

test.each<[string, readonly Work[], object | undefined]>([
    ["edits with no check", [edit("src/a.ts"), edit("src/b.ts")], { state: "unproven", paths: ["src/a.ts", "src/b.ts"] }],
    // Some adapters name the file only on the diff.
    ["an edit known only by its diff", [edit("", { locations: [], content: [{ type: "diff", path: "src/a.ts", newText: "next" }] })], { state: "unproven", paths: ["src/a.ts"] }],
    ["a check passed after the last edit", [edit("src/a.ts"), shell("pnpm test a.test.ts", PASSED)], { state: "verified", paths: ["src/a.ts"], check: "pnpm test a.test.ts" }],
    ["an edit after the check", [edit("src/a.ts"), shell("pnpm test", PASSED), edit("src/b.ts")], { state: "unproven" }],
    ["a suite that exits non-zero, whatever the call says", [edit("src/a.ts"), shell("pnpm test", "1 failed\n--- [exit 1, 4s]")], { state: "failing" }],
    ["a failed call with no exit code to read", [edit("src/a.ts"), shell("pnpm test", "no footer here", "failed")], { state: "failing" }],
    ["a failed edit", [failedEdit], { state: "no-code" }],
    ["only prose edited", [edit("docs/guide/updates.md")], { state: "no-code" }],
    ["nothing edited", [shell("rg needle src", PASSED)], { state: "no-code" }],
    ["nothing seen", [], undefined],
])("%s", (_what, work, verdict) => {
    for (const each of work) {
        each("child-1");
    }
    // A sibling's checks are its own, and a call no child is named on opens no ledger.
    edit("src/other.ts")("child-2");
    shell("pnpm test", PASSED)("child-2");
    if (verdict === undefined) {
        expect(childVerification(actors, "child-1")).toBeUndefined();
    } else {
        expect(childVerification(actors, "child-1")).toMatchObject(verdict);
    }
});

test("a call that settles once its child is forgotten does not reopen its ledger", () => {
    noteChildWork(actors, { kind: "tool_call", id: "late", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" }, "child-1");
    forgetChild(actors, "child-1");
    noteChildWork(actors, { kind: "tool_call_update", id: "late", status: "completed", content: [{ type: "text", text: PASSED }] }, undefined);
    expect(childVerification(actors, "child-1")).toBeUndefined();
});

// The shinobi-society audit (2026-11-17): a child that edited only by `sed -i` read `no-code` to its parent, since its
// ledger had no shell-edit scanner while its own turn's did.
describe("a child's shell edits", () => {
    const sed = shell("sed -i s/a/b/ src/parser.ts", "--- [exit 0, 0s]");

    // An in-process subagent shares its parent's tree, so its parent's scanner reads for it.
    test.each(["child-1", "parent-1"])("are attributed by the scanner filed for %s", async (scanner) => {
        openSpawnedChild({ conversationId: "parent-1", conversations: actors, subagentsDir: undefined }, { id: "child-1" });
        actors.holdings(TURN_SHELL_EDITS).hold(scanner, scanner, async () => ["src/parser.ts"]);
        sed("child-1");
        expect(await settledChildVerification(actors, "child-1")).toEqual({ state: "unproven", paths: ["src/parser.ts"] });
    });

    test("reach the stamp taken as the child ended, once the scan lands", async () => {
        const gate = Promise.withResolvers<void>();
        actors.holdings(TURN_SHELL_EDITS).hold("child-1", "child-1", async () => {
            await gate.promise;
            return ["src/parser.ts"];
        });
        edit("src/lexer.ts")("child-1");
        sed("child-1");
        const record: Parameters<typeof stampChildVerification>[1] = { id: "child-1" };
        stampChildVerification(actors, record);
        expect(record.verification).toEqual({ state: "unproven", paths: ["src/lexer.ts"] });
        gate.resolve();
        await settledChildVerification(actors, "child-1");
        expect(record.verification).toEqual({ state: "unproven", paths: ["src/lexer.ts", "src/parser.ts"] });
    });
});
