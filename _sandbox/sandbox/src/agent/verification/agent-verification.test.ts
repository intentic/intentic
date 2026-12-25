import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import {
    type CheckOutcome,
    checkOutcome,
    classifyCommand,
    commandExitCode,
    createFrameLedger,
    createVerificationLedger,
    type VerificationStanding,
} from "./agent-verification.js";

describe("command classification", () => {
    test.each([
        ["pnpm -C _shared/workspace-ignore test", "test"],
        ["./node_modules/.bin/vitest run src/a.test.ts", "test"],
        ["CI=1 npx vitest run", "test"],
        ["./node_modules/.bin/tsgo --noEmit -p tsconfig.json", "typecheck"],
        ["bun check -p tsconfig.test.json", "typecheck"],
        ["bun run check", "lint"],
        ["pnpm oxlint --deny-warnings", "lint"],
        ["cargo test -V --lib", "test"],
        ["go build ./...", "build"],
        ["npm run verify", "test"],
        ["pnpm test:unit", "test"],
        // The strongest task a runner is asked for.
        ["pnpm turbo run typecheck test", "test"],
        ["turbo run build --filter=web", "build"],
        ["cat package.json", undefined],
        // A check named only as an argument, and a name that is a check only behind a package manager: bare, `test` is the
        // shell builtin.
        ["git commit -m 'add test'", undefined],
        ["echo test", undefined],
        ["test -f package.json", undefined],
        ["npx test", undefined],
        ["turbo run dev", undefined],
        // A tool asked about itself ran nothing; `bun test --help` once read as a passing test run.
        ["bun test --help", undefined],
        ["tsc -v", undefined],
        ["pnpm turbo run test --help", undefined],
        ["cargo --version", undefined],
    ] as const)("%s proves %p", (command, kind) => {
        expect(classifyCommand(command)).toBe(kind);
    });
});

const A = `${WORKSPACE_ROOT}/src/a.ts`;

// Codex hands over every command as `/bin/bash -lc '…'`; read as the word `bash`, none of its checks ever counted. And of
// a whole line, the invocation that proved it is the one the card names (the shinobi-society audit, 2026-11-17).
test.each([
    ["/bin/bash -lc 'pnpm --filter @intentic/sandbox test agent-verification'", "pnpm --filter @intentic/sandbox test agent-verification"],
    [`bash -lc "cd /work/intentic && pnpm typecheck"`, "pnpm typecheck"],
    [`sh -c 'eval "pnpm test"'`, "pnpm test"],
    ["cd /work && bash -lc 'pnpm test'", "pnpm test"],
    ["cd crates/net && cargo test -p net 2>&1 | tail -40", "cargo test -p net"],
    ["pnpm lint && pnpm test", "pnpm test"],
    ["cd a && cargo test -p a; cd ../b && cargo test -p b", "cargo test -p a && cargo test -p b"],
    [`cd web && CI=1 pnpm exec suites "src/a b.test.ts" 2>&1 | grep -v noise`, "pnpm exec suites 'src/a b.test.ts'"],
    ["CI=1 npx vitest run", "CI=1 npx vitest run"],
    ["/bin/bash -lc 'cat package.json'", undefined],
    [`bash -lc 'grep -n "pnpm test|tsc" notes.txt'`, undefined],
    ["which bun; bun --version; bun test --help | head", undefined],
])("%s is the check %p", (command, check) => {
    const ledger = createVerificationLedger();
    ledger.noteEdit(A);
    ledger.noteCommand(command, "passed");
    expect(ledger.standing()).toEqual({ state: check === undefined ? "unproven" : "verified", paths: [A], check });
});

// Verified only when the latest run of every kind of check after the last edit passed. "Last edit" is the last a check
// could speak to, so prose neither asks for one nor reopens anything.
type Step = string | readonly [string, CheckOutcome];
test.each<[string, readonly Step[], VerificationStanding["state"], string | undefined]>([
    ["a pass after the edit", [A, ["pnpm test", "passed"]], "verified", "pnpm test"],
    ["a pass before it", [["pnpm test", "passed"], A], "unproven", undefined],
    ["prose after a pass", [A, ["pnpm test", "passed"], "README.md"], "verified", "pnpm test"],
    ["prose alone", ["README.md", "CHANGELOG", ["pnpm test", "failed"]], "no-code", undefined],
    ["a pass then a failure", [A, ["pnpm test", "passed"], ["pnpm test src/a.test.ts", "failed"]], "failing", "pnpm test src/a.test.ts"],
    ["a failure then a pass", [A, ["pnpm test", "failed"], ["pnpm test", "passed"]], "verified", "pnpm test"],
    ["a failing typecheck under a passing test", [A, ["pnpm typecheck", "failed"], ["pnpm test", "passed"]], "failing", "pnpm typecheck"],
    ["a pass beside a check that never started", [A, ["pnpm test", "passed"], ["pnpm typecheck", "unstarted"]], "unproven", undefined],
    ["a check that never started, then its pass", [A, ["vitest run", "unstarted"], ["pnpm test", "passed"]], "verified", "pnpm test"],
])("%s", (_what, steps, state, check) => {
    const ledger = createVerificationLedger();
    for (const step of steps) {
        if (typeof step === "string") {
            ledger.noteEdit(step);
        } else {
            ledger.noteCommand(...step);
        }
    }
    expect(ledger.standing()).toEqual({ state, paths: state === "no-code" ? [] : [A], check });
});

// Same ledger fed provider-normalized frames (agent/tool-calls.ts) instead of hook events, so a case proven here holds
// for any provider.
type CallUpdate = Extract<AgentEvent, { kind: "tool_call_update" }>;
const editCall = (id: string, status: "completed" | "failed" = "completed"): AgentEvent => ({ kind: "tool_call", id, name: "Edit", category: "edit", status, locations: [{ path: A }] });
const shellCall = (id: string, command: string): AgentEvent => ({ kind: "tool_call", id, name: "Bash", category: "execute", status: "in_progress", target: command });
const shellResult = (id: string, text: string, over: Partial<CallUpdate> = {}): CallUpdate => ({ kind: "tool_call_update", id, status: "completed", content: [{ type: "text", text }], ...over });

describe("the frame-fed ledger", () => {
    test.each<[string, string, CallUpdate, VerificationStanding["state"]]>([
        ["a pass by its footer", "pnpm test", shellResult("2", "1 passed\n--- [exit 0, 2s]"), "verified"],
        // Codex reports no footer: the call's own status carries the exit.
        ["a pass by its status", "/bin/bash -lc 'pnpm test'", shellResult("2", "1 passed"), "verified"],
        ["a failure by its status", "/bin/bash -lc 'pnpm test'", shellResult("2", "1 failed", { status: "failed" }), "failing"],
        ["a footer over the call's status", "pnpm test", shellResult("2", "1 failed\n--- [exit 1, 4s]"), "failing"],
        ["a reported number over the call's status", "pnpm test", shellResult("2", "2 failed", { exitCode: 1 }), "failing"],
        ["a check still running", "pnpm test", shellResult("2", "running…", { status: "in_progress" }), "unproven"],
        // `pnpm vitest run | tail` with vitest missing exited 0 through the pipe.
        ["a masked pipeline whose check never started", "pnpm vitest run | tail -5", shellResult("2", "--- [exit 0 (pipeline: 127 0 — an earlier stage failed), 0s]"), "unproven"],
        // A passing `cargo test | grep FAILED | head` once read as failing on grep's no-match 1.
        ["a filter that matched nothing", "cargo test 2>&1 | grep FAILED | head", shellResult("2", "--- [exit 0 (pipeline: 0 1 0 — an earlier stage failed), 9s]"), "verified"],
    ])("%s", (_what, command, result, state) => {
        const ledger = createFrameLedger();
        ledger.note(editCall("1"));
        ledger.note(shellCall("2", command));
        ledger.note(result);
        expect(ledger.standing().state).toBe(state);
    });

    test("only an edit that went through is work to prove, and one that carries just its diff counts", () => {
        const ledger = createFrameLedger();
        ledger.note(editCall("1", "failed"));
        ledger.note({ kind: "tool_call", id: "2", name: "Read", category: "read", status: "completed", locations: [{ path: A }] });
        expect(ledger.standing().state).toBe("no-code");
        // An ACP agent sends the change itself rather than the path it came from.
        ledger.note({ kind: "tool_call", id: "3", name: "write", category: "edit", status: "completed", content: [{ type: "diff", path: A, newText: "next" }] });
        expect(ledger.standing()).toEqual({ state: "unproven", paths: [A], check: undefined });
    });
});

describe("reading how a command exited", () => {
    test.each([
        ["1 passed\n--- [exit 0, 2s]", 0],
        ["--- [exit 1, 2s] 40 lines filtered to 3", 1],
        ["--- [exit 0 (pipeline: 127 0 — an earlier stage failed), 0s]", 127],
        ["--- [exit 0 (pipeline: 141 2 0 — an earlier stage failed), 0s]", 2],
        ["Exited with code 127", 127],
        ["output\nCommand exited with code 1", 1],
        ["Exit code: 2", 2],
        ["[exit status 3]", 3],
        ["done", undefined],
        ["✓ reports the child's exit code 1 to the caller", undefined],
    ] as const)("%j exited %p", (text, code) => {
        expect(commandExitCode(text)).toBe(code);
    });

    // grep and rg exit 1 when nothing matched: past the first stage that is the filter's answer, not a failure.
    test.each([
        ["cargo test 2>&1 | grep FAILED | head", "--- [exit 0 (pipeline: 0 1 0 — an earlier stage failed), 0s]", 0],
        ["pnpm test 2>&1 | grep FAIL", "--- [exit 1 (pipeline: 0 1 — the filter matched nothing), 0s]", 0],
        ["pnpm test 2>&1 | rg -n FAIL", "--- [exit 1 (pipeline: 0 1 — the filter matched nothing), 0s]", 0],
        ["bash -lc 'pnpm test | grep FAIL'", "--- [exit 1 (pipeline: 0 1 — the filter matched nothing), 0s]", 0],
        ["pnpm test 2>&1 | grep FAIL", "--- [exit 1 (pipeline: 1 1 — an earlier stage failed), 0s]", 1],
        ["cargo test 2>&1 | grep FAILED | head", "--- [exit 0 (pipeline: 101 1 0 — an earlier stage failed), 0s]", 101],
        ["grep -n TODO src/a.ts | head", "--- [exit 0 (pipeline: 1 0 — an earlier stage failed), 0s]", 1],
        ["pnpm test | sort | head", "--- [exit 0 (pipeline: 0 1 0 — an earlier stage failed), 0s]", 1],
        // Statuses of another length are not the last pipeline's: no stage is known to be a filter.
        ["pnpm test | grep FAIL | head; echo done", "--- [exit 0 (pipeline: 0 1 0 — an earlier stage failed), 0s]", 1],
        // No statuses: with no pipefail the pipeline's 1 is its last stage's, the filter that matched nothing.
        ["pnpm test 2>&1 | grep FAIL", "--- [exit 1, 0s]", 0],
        ["cargo test 2>&1 | rg FAILED", "Exit code: 1", 0],
        ["set -o pipefail; pnpm test 2>&1 | grep FAIL", "--- [exit 1, 0s]", 1],
        ["grep -n TODO src/a.ts", "Exit code: 1", 1],
        ["pnpm test 2>&1 | grep FAIL | sort", "Exit code: 1", 1],
        ["pnpm test 2>&1 | grep FAIL", "Exit code: 2", 2],
    ] as const)("%s with %j exited %p", (command, text, code) => {
        expect(commandExitCode(text, command)).toBe(code);
    });

    // Runtimes that hand back one number and no per-stage statuses (Codex, ACP, Devin).
    test.each([
        [{ status: "failed", text: "", exitCode: 1, command: "cargo test 2>&1 | grep -E 'FAILED|panicked'" }, "passed"],
        [{ status: "failed", text: "", exitCode: 1, command: "bash -lc 'pnpm test | grep FAIL'" }, "passed"],
        [{ status: "failed", text: "", exitCode: 1, command: "cargo test" }, "failed"],
        [{ status: "failed", text: "", exitCode: 101, command: "cargo test | grep FAILED" }, "failed"],
    ] as const)("a bare exit code: %j is %s", (input, outcome) => {
        expect(checkOutcome(input)).toBe(outcome);
    });

    test.each([
        [{ status: "completed", text: "ok" }, "passed"],
        [{ status: "failed", text: "boom" }, "failed"],
        [{ status: "completed", text: "", exitCode: 126 }, "unstarted"],
        [{ status: "completed", text: "sh: 1: vitest: not found" }, "unstarted"],
        [{ status: "failed", text: "bash: ./node_modules/.bin/tsc: No such file or directory" }, "unstarted"],
        [{ status: "failed", text: "Error: ENOENT: no such file or directory, open 'a.json'" }, "failed"],
        [{ status: "failed", text: "cat: fixtures/a.json: No such file or directory" }, "failed"],
        [{ status: "completed", text: "Exited with code 1" }, "failed"],
    ] as const)("%j is %s", (input, outcome) => {
        expect(checkOutcome(input)).toBe(outcome);
    });
});

// Three quarters of edits arrive as shell commands (`sed -i`, a heredoc rewrite); the ledger asks which files each one wrote.
describe("the frame-fed ledger with shell edits", () => {
    // Writes per command, keyed by the moment the command started, as the tree would answer.
    const tree = (writes: Record<string, readonly string[]>) => {
        let clock = 0;
        const startedBy = new Map<number, string>();
        return {
            now: () => (clock += 1),
            name: (command: string) => startedBy.set(clock, command),
            edits: async (since: number) => writes[startedBy.get(since) ?? ""] ?? [],
        };
    };

    test("an edit and its test in one command: the edit comes first, so the test proves it", async () => {
        const command = "python3 - <<'EOF'\nopen('src/a.ts','w').write('x')\nEOF\npnpm test src/a.test.ts";
        const fake = tree({ [command]: [A] });
        const ledger = createFrameLedger(fake.edits, fake.now);
        ledger.note(shellCall("1", command));
        fake.name(command);
        ledger.note(shellResult("1", "1 passed\n--- [exit 0, 2s]"));
        await ledger.settled();
        expect(ledger.standing().state).toBe("verified");
    });

    test("a shell edit after the last passing check leaves the work unproven", async () => {
        const fake = tree({ "sed -i s/a/b/ src/a.ts": [A] });
        const ledger = createFrameLedger(fake.edits, fake.now);
        ledger.note(editCall("1"));
        ledger.note(shellCall("2", "pnpm test src/a.test.ts"));
        ledger.note(shellResult("2", "1 passed\n--- [exit 0, 2s]"));
        ledger.note(shellCall("3", "sed -i s/a/b/ src/a.ts"));
        fake.name("sed -i s/a/b/ src/a.ts");
        ledger.note(shellResult("3", ""));
        await ledger.settled();
        expect(ledger.standing()).toEqual({ state: "unproven", paths: [A], check: undefined });
    });

    test("an edit call that settles while a command's scan is out still lands after that command", async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const ledger = createFrameLedger(async () => {
            await gate;
            return [];
        });
        ledger.note(shellCall("1", "pnpm test src/a.test.ts"));
        ledger.note(shellResult("1", "1 passed\n--- [exit 0, 2s]"));
        ledger.note(editCall("2"));
        release();
        await ledger.settled();
        expect(ledger.standing().state).toBe("unproven");
    });

    test("a scan that fails attributes nothing and still reads the command", async () => {
        const ledger = createFrameLedger(async () => {
            throw new Error("git is gone");
        });
        ledger.note(editCall("1"));
        ledger.note(shellCall("2", "pnpm test src/a.test.ts"));
        ledger.note(shellResult("2", "1 passed\n--- [exit 0, 2s]"));
        await ledger.settled();
        expect(ledger.standing().state).toBe("verified");
    });
});
