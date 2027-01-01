import type { PreviousRun } from "../system/boot/restarts/restart-record.js";
import { problemOfEnd, problemOfLand } from "./problem-of.js";

const ended = (change: Partial<PreviousRun>): PreviousRun => ({ ended: "crashed", graceful: false, version: "1.479.0", ...change });

test("a daemon that died says how, under the version that died; one stopped, or ended by nobody knows what, says nothing", () => {
    expect(problemOfEnd(ended({}))).toEqual({ kind: "crash", code: "crashed", version: "1.479.0" });
    expect(problemOfEnd(ended({ fatalError: "Allocation failed - JavaScript heap out of memory" }))).toEqual({
        kind: "crash",
        code: "uncoded",
        words: "* failed * heap out of memory",
        version: "1.479.0",
    });
    expect(problemOfEnd(ended({ ended: "netd-stuck" }))).toMatchObject({ code: "stuck" });
    expect(problemOfEnd(ended({ ended: "oom-victim" }))).toMatchObject({ code: "memory" });
    // The kernel killed something beside it: memory is why, whatever the marker says.
    const postMortem = { cause: "memory", killed: [], netd: [], culprits: [], summary: "" } as const;
    expect(problemOfEnd(ended({ ended: "killed", postMortem: { ...postMortem, killed: [], netd: [], culprits: [] } }))).toMatchObject({ code: "memory" });
    for (const quiet of ["stopped", "exited", "killed", "unknown"] as const) {
        expect(problemOfEnd(ended({ ended: quiet }))).toBeUndefined();
    }
    expect(problemOfEnd(undefined)).toBeUndefined();
});

test("a land that broke goes by its code, and one without goes by its known words", () => {
    expect(problemOfLand({ conversationId: "c1", reason: "fatal: bad object 3e03077", code: "unlinked" })).toMatchObject({ kind: "land", code: "unlinked" });
    expect(problemOfLand({ conversationId: "c1", reason: "could not read /work/plan.md" })).toMatchObject({ kind: "land", code: "uncoded", words: "could not read *" });
    // A code that is no name would have the platform refuse every problem sent with it.
    expect(problemOfLand({ conversationId: "c1", reason: "connection reset", code: "git exited: 128" })).toMatchObject({ code: "uncoded", words: "connection reset" });
});
