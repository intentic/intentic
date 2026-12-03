import type { SessionBlock } from "./claude-session-copy.js";
import { trimPlan } from "./claude-session-trim.js";

// Hand-written chains of calls and results, so which result goes and why is arithmetic.

const use = (id: string, name: string, input: Record<string, string | number | boolean>): SessionBlock => ({ type: "tool_use", id, name, input });
const result = (id: string, content: string, failed = false): SessionBlock =>
    failed ? { type: "tool_result", tool_use_id: id, content, is_error: true } : { type: "tool_result", tool_use_id: id, content };

// What the CLI's Read returns: each line numbered, then a tab. Lines long enough that a few outweigh a stub.
const numbered = (first: number, last: number): string =>
    Array.from({ length: last - first + 1 }, (_, index) => `${first + index}\tconst row${first + index} = compute(${first + index}); // with a comment`).join("\n");
const OUTPUT = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"].map((file) => `src/agent/providers/${file} | 12 ++++++------`).join("\n");

const read = (id: string, path: string, lines: readonly [number, number], input: Record<string, number> = {}): SessionBlock[] => [
    use(id, "Read", { file_path: path, ...input }),
    result(id, numbered(...lines)),
];
const bash = (id: string, command: string, output = OUTPUT, failed = false): SessionBlock[] => [use(id, "Bash", { command }), result(id, output, failed)];
// Results that only fill the newest-`keep` window, naming nothing.
const filler = (count: number): SessionBlock[] => Array.from({ length: count }, (_, index) => [use(`f${index}`, "TaskUpdate", { taskId: String(index) }), result(`f${index}`, "Updated")]).flat();

const why = (blocks: readonly SessionBlock[], id: string, keep = 10): string | undefined => trimPlan(blocks, keep).cleared.get(id)?.why;

describe("superseded reads", () => {
    it("keeps a whole read when a later read shows only part of it", () => {
        const blocks = [...read("whole", "/a.ts", [1, 50]), ...read("part", "/a.ts", [10, 14], { offset: 10, limit: 5 })];
        expect(trimPlan(blocks, 10).cleared.size).toBe(0);
    });

    it("clears a partial read once a later whole read shows it again, and says where", () => {
        const blocks = [...read("part", "/a.ts", [10, 14], { offset: 10, limit: 5 }), ...read("whole", "/a.ts", [1, 50])];
        const plan = trimPlan(blocks, 10);
        expect(plan.cleared.get("part")).toEqual({
            why: "reread",
            stub: "[Output cleared at hand-off to save context: Read /a.ts, was 5 lines. Later reads of /a.ts show these lines again.]",
        });
        expect(plan.kept).toEqual(new Set(["whole"]));
    });

    it("clears a read once later partial reads cover every line of it between them, and not with a line missing", () => {
        const first = read("first", "/a.ts", [1, 40], { offset: 1, limit: 40 });
        const head = read("head", "/a.ts", [1, 20], { offset: 1, limit: 20 });
        expect(why([...first, ...head, ...read("tail", "/a.ts", [21, 40], { offset: 21, limit: 20 })], "first")).toBe("reread");
        expect(why([...first, ...head, ...read("gap", "/a.ts", [22, 40], { offset: 22, limit: 19 })], "first")).toBeUndefined();
    });

    it("reads the span off the line numbers the result carries, over what the call asked for", () => {
        // Asked for 100 lines from 30 of a file that ends at 35: the later read of 1-40 shows all of it.
        const blocks = [...read("short", "/a.ts", [30, 35], { offset: 30, limit: 100 }), ...read("later", "/a.ts", [1, 40], { offset: 1, limit: 40 })];
        expect(why(blocks, "short")).toBe("reread");
    });

    it("never takes the CLI's 'unchanged since your last read' reply for the lines it points back at", () => {
        const blocks = [...read("real", "/a.ts", [1, 50]), use("again", "Read", { file_path: "/a.ts" }), result("again", "File unchanged since last read. Refer to the earlier result.")];
        expect(why(blocks, "real")).toBeUndefined();
    });

    it("clears every earlier read of a file a later Write replaced, but keeps them across an Edit", () => {
        const before = [...read("r1", "/a/./b.ts", [1, 50]), ...read("r2", "/a/b.ts", [60, 70], { offset: 60, limit: 11 })];
        const written = trimPlan([...before, use("w", "Write", { file_path: "/a/b.ts", content: "new" }), result("w", "written")], 10);
        expect([written.cleared.get("r1")?.why, written.cleared.get("r2")?.why]).toEqual(["rewritten", "rewritten"]);
        expect(written.cleared.get("r1")?.stub).toContain("/a/b.ts was written again later; re-read it if you need it.");
        for (const name of ["Edit", "MultiEdit"]) {
            const edited = trimPlan([...before, use("e", name, { file_path: "/a/b.ts", old_string: "x", new_string: "y" }), result("e", "edited")], 10);
            expect(edited.cleared.size).toBe(0);
        }
    });

    it("leaves the earlier snapshot current when the later read or write failed", () => {
        const blocks = [...read("r", "/a", [1, 5]), use("w", "Write", { file_path: "/a" }), result("w", "denied", true), use("r2", "Read", { file_path: "/a" }), result("r2", numbered(1, 5), true)];
        expect(trimPlan(blocks, 10).cleared.size).toBe(0);
    });
});

describe("repeated commands", () => {
    it("clears a command's output once the same command ran again and succeeded", () => {
        const plan = trimPlan([...bash("b1", "git diff --stat"), ...bash("b2", "git log -1"), ...bash("b3", "git diff --stat ", "clean")], 10);
        expect(plan.cleared.get("b1")).toEqual({
            why: "rerun",
            stub: "[Output cleared at hand-off to save context: Bash git diff --stat, was 5 lines. A later run of the same command shows its newer output.]",
        });
        expect(plan.kept).toEqual(new Set(["b2", "b3"]));
    });

    it("clears a failed run a later run passed, and keeps a run when the later one failed or either went to the background", () => {
        expect(why([...bash("b1", "pnpm test", OUTPUT, true), ...bash("b2", "pnpm test")], "b1")).toBe("rerun");
        expect(why([...bash("b1", "pnpm test"), ...bash("b2", "pnpm test", "1 failed", true)], "b1")).toBeUndefined();
        const background = [use("b1", "Bash", { command: "pnpm dev", run_in_background: true }), result("b1", "started job 1"), ...bash("b2", "pnpm dev")];
        expect(why(background, "b1")).toBeUndefined();
    });
});

describe("what ages out", () => {
    it("keeps an old file result a recent call names, by its path or its last two parts, and nothing a lookalike names", () => {
        const blocks = [
            ...read("named", "/repo/src/deep/a.ts", [1, 9]),
            ...read("lookalike", "/repo/src/a.ts", [1, 9]),
            ...read("unnamed", "/repo/src/b.ts", [1, 9]),
            ...filler(4),
            ...bash("sed", "sed -n 1,5p deep/a.ts && cat src/data.ts"),
        ];
        const plan = trimPlan(blocks, 2);
        expect(plan.referenced).toEqual(new Set(["named"]));
        expect(plan.cleared.get("lookalike")?.why).toBe("aged");
        expect(plan.cleared.get("unnamed")?.stub).toBe("[Output cleared at hand-off to save context: Read /repo/src/b.ts, was 9 lines. Re-read /repo/src/b.ts if you need it.]");
    });

    it("lets a file result age out once the call naming it is older than the window", () => {
        const blocks = [...read("named", "/repo/a.ts", [1, 9]), use("e", "Edit", { file_path: "/repo/a.ts" }), result("e", "edited"), ...filler(30)];
        const plan = trimPlan(blocks, 2, { referenceWindow: 20 });
        expect(plan.referenced.size).toBe(0);
        expect(trimPlan(blocks, 2, { referenceWindow: 40 }).referenced).toEqual(new Set(["named"]));
    });

    it("never ages out guidance: instruction files read or printed, and a Skill's result", () => {
        const blocks = [
            ...read("agents", "/repo/AGENTS.md", [1, 30]),
            ...read("style", "/repo/.intentic/config/roles/ux/guide.md", [1, 30]),
            use("skill", "Skill", { skill: "frontend-design" }),
            result("skill", "Launching skill: frontend-design"),
            ...bash("printed", "cat /root/.claude/skills/intentic/SKILL.md | head -80"),
            ...read("code", "/repo/x.ts", [1, 30]),
            ...filler(10),
        ];
        const plan = trimPlan(blocks, 3);
        expect(plan.guidance).toEqual(new Set(["agents", "style", "skill", "printed"]));
        expect(plan.cleared.get("code")?.why).toBe("aged");
    });

    it("still clears guidance a later read shows again", () => {
        const blocks = [...read("old", "/repo/CLAUDE.md", [1, 30]), ...filler(10), ...read("new", "/repo/CLAUDE.md", [1, 30])];
        const plan = trimPlan(blocks, 3);
        expect(plan.cleared.get("old")?.why).toBe("reread");
        expect(plan.kept.has("new")).toBe(true);
    });

    it("leaves an output no longer than its stub as it was, while counting nothing as kept", () => {
        const plan = trimPlan([...bash("tiny", "ls", "a.ts"), ...bash("big", "git diff --stat"), ...filler(2)], 2);
        expect(plan.kept.has("tiny") || plan.cleared.has("tiny")).toBe(false);
        expect(plan.cleared.get("big")?.why).toBe("aged");
    });

    it("with no limit keeps every result, superseded or not", () => {
        const blocks = [...bash("b1", "ls"), ...bash("b2", "ls")];
        expect(trimPlan(blocks, Number.POSITIVE_INFINITY)).toMatchObject({ kept: new Set(["b1", "b2"]), cleared: new Map() });
    });
});
