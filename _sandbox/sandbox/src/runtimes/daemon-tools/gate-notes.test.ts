import type { HeldRun } from "../../agent/run/held/held-run.js";
import { gateNotesOf } from "./gate-notes.js";

// The gate's word on a call, as the daemon after the one that gave it reads it back.

// SAFETY: the notes are all this reads of a held run, and `note` all it calls.
const run = (written: unknown[], before?: readonly unknown[]): HeldRun =>
    ({ note: async (note: unknown) => void written.push(JSON.parse(JSON.stringify(note))), ...(before === undefined ? {} : { takeover: { notes: before } }) }) as unknown as HeldRun;

const CALL = { id: "call_0", tool: "Bash", input: { command: "rm -r build" }, cwd: "/w" };

test("the next daemon gives the very same call the same answer, once", async () => {
    const written: unknown[] = [];
    await gateNotesOf(run(written)).keep(CALL, { decision: "allow" }, { allowed: true, asked: true });
    const next = gateNotesOf(run([], [{ dir: "/tmp/x" }, ...written]));
    expect(next.records.get("call_0")).toEqual({ allowed: true, asked: true });
    expect(next.given(CALL)).toEqual({ verdict: { decision: "allow" }, record: { allowed: true, asked: true } });
    expect(next.given(CALL)).toBeUndefined();
});

test("another call under the same id, as a model's server may number them, is nobody's yet", async () => {
    const written: unknown[] = [];
    await gateNotesOf(run(written)).keep(CALL, { decision: "allow" });
    const next = gateNotesOf(run([], written));
    expect(next.given({ ...CALL, input: { command: "rm -r /" } })).toBeUndefined();
    expect(next.given({ ...CALL, cwd: "/" })).toBeUndefined();
    expect(next.given({ ...CALL, id: undefined })).toBeUndefined();
});
