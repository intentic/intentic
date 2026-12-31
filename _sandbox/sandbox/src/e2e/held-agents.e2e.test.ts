import { join } from "node:path";
import type { ScriptedStep } from "@intentic/fake-model";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { e2eTier } from "@intentic/testing/e2e";
import { switchScript } from "@intentic/testing/sandbox-box";
import type { StartedTestContainer } from "testcontainers";
import { daemonUrl, startSandboxContainer, until } from "../harness/e2e-harness.js";
import { type Asked, FAULTS_DIR, MODEL_PORT } from "./held-agents-model.testing.js";

// The daemon of a real sandbox killed with -9 while agents are at work, each caught at another moment, with the parts held
// outside it (agent/run/held). Every turn has to end as if nothing had happened: each step in its rows once, and the model
// asked for each once. The one thing that is asked again is an answer the model was in the middle of, which came through
// the daemon and broke off with it.
// The same over a release that netd switches the sandbox to (netd's switching.blood), which ends the daemon and starts another
// program's in the same container.
const tier = e2eTier("agents over a daemon that is killed (real container, real Claude Code, fake model)", { enabledBy: "INTENTIC_E2E" });

// Runs until the test lets it go, so it is under way when the daemon dies. An answer said over a time waits for the same
// (held-agents-model.testing.ts).
const HELD_UP = `while [ ! -e ${FAULTS_DIR}/go ]; do sleep 0.1; done`;
// It names its timeout: without one it comes back after 20 seconds, still running (bin/tmux-run), and a daemon may take
// longer than that to be back.
const heldUp = (before: string, after: string): ScriptedStep => ({ call: { name: "Bash", args: { command: `${before}${HELD_UP}; ${after}`, timeout: 600_000 } } });
const WORDS = Array.from({ length: 60 }, (_word, n) => `word${String(n)}`).join(" ");
const QUESTION = { questions: [{ question: "Which one?", header: "Pick", options: [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }] }] };

interface Case {
    readonly script: readonly ScriptedStep[];
    // The step the turn has to be at when the daemon dies.
    readonly at: number;
    readonly turn?: Record<string, unknown>;
    readonly answer?: Record<string, unknown>;
    // Said into the turn with the daemon that dies, and with the one after it.
    readonly before?: string;
    readonly after?: string;
    // Its Claude Code is another version's than the next daemon starts, so that daemon ends its agent and runs the turn again
    // as every cut turn does.
    readonly moved?: true;
    // What the turn's rows are to be, the prompt left out: prose, `$ <output of a step>`, or the row's role and its words.
    readonly rows: readonly string[];
    // The steps the model is to be asked for.
    readonly asked: readonly number[];
}

const CASES: Record<string, Case> = {
    // The model is talking.
    streaming: {
        script: [{ shell: "echo first" }, { text: `Starting. ${WORDS} END`, overMs: 4_000 }],
        at: 1,
        rows: ["$ first", `Starting. ${WORDS} END`],
        asked: [0, 1, 1],
    },
    // A command of the CLI's own runs, in a namespace of the turn's own.
    command: {
        script: [heldUp("echo begin; ", "echo end"), { shell: "echo next" }, { text: "Both ran." }],
        at: 0,
        turn: { isolated: true },
        rows: ["$ begin\nend", "$ next", "Both ran."],
        asked: [0, 1, 2],
    },
    // An in-process tool of Intentic's runs: one that waits for a person, whose card comes back up.
    question: {
        script: [{ call: { name: "mcp__ui__ask", args: QUESTION } }, { text: "Thanks." }],
        at: 0,
        answer: { kind: "question", answers: { "Which one?": ["Blue"] } },
        rows: ["$ The user answered:\n- Pick: Blue", "Thanks."],
        asked: [0, 1],
    },
    permission: {
        script: [{ shell: "echo allowed" }, { text: "Ran it." }],
        at: 0,
        turn: { permissionMode: "default" },
        answer: { kind: "permission", decision: "once" },
        rows: ["$ allowed", "Ran it."],
        asked: [0, 1],
    },
    // Something was said into the turn, before and after.
    steered: {
        script: [heldUp("", "echo heard"), { text: "Heard both." }],
        at: 0,
        before: "steer:before please",
        after: "steer:after please",
        rows: ["$ heard", "user: steer:before please", "user: steer:after please", "Heard both."],
        asked: [0, 1],
    },
    moved: {
        script: [heldUp("", "echo never"), { text: "Ran again." }],
        at: 0,
        moved: true,
        rows: ["$ ", "notice: Sandbox back; picked up where it left off. Its background jobs ended.", "Ran again."],
        asked: [0, 1],
    },
};

interface End {
    readonly how: string;
    readonly parts: string;
    // Ends the daemon of now, named by its pid.
    readonly script: (daemon: string) => string;
}

const ENDS: readonly End[] = [
    { how: "killed with -9", parts: "held-agents", script: (daemon) => `kill -9 ${daemon}` },
    {
        how: "switched to another program",
        parts: "held-agents,switch-in-place",
        // The daemon says that it may be switched a moment after it is ready.
        script: () => `until [ -e /run/intentic/switch.json ]; do sleep 0.1; done; ${switchScript()}`,
    },
];

const idOf = (name: string): string => `held-${name}-aaaa`;

describe.skipIf(!tier.runs).each(ENDS)(`${tier.title}: $how`, ({ parts, script: ending }) => {
    let container: StartedTestContainer;

    beforeAll(async () => {
        const model = await Bun.build({ entrypoints: [join(import.meta.dirname, "held-agents-model.testing.ts")], target: "node", format: "esm", conditions: ["@intentic/src"] });
        container = await startSandboxContainer(
            { INTENTIC_REBUILT_PARTS: parts, ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(MODEL_PORT)}`, ANTHROPIC_API_KEY: "fake" },
            { namespaces: true },
        );
        await container.copyContentToContainer([
            { content: await model.outputs[0]!.text(), target: `${FAULTS_DIR}/model.mjs` },
            { content: JSON.stringify(Object.fromEntries(Object.entries(CASES).map(([name, { script }]) => [name, script]))), target: `${FAULTS_DIR}/script.json` },
        ]);
        await inside(`nohup node ${FAULTS_DIR}/model.mjs > ${FAULTS_DIR}/model.log 2>&1 &`);
    }, 1_200_000);

    afterAll(async () => {
        await container?.stop().catch(() => undefined);
    }, 120_000);

    const inside = async (script: string): Promise<string> => (await container.exec(["bash", "-c", script])).output.trim();
    const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        const response = await fetch(`${daemonUrl(container)}${path}`, {
            method,
            headers: { "content-type": "application/json" },
            signal: AbortSignal.timeout(15_000),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (!response.ok) {
            throw new Error(`${method} ${path}: ${String(response.status)} ${await response.text()}`);
        }
        return (await response.json()) as T;
    };
    const summary = (name: string) => call<{ readonly run?: string; readonly status: string; readonly chat?: { readonly offers?: readonly { readonly kind: string; readonly id: string }[] } }>("GET", `/agents/${idOf(name)}`);
    const asked = async (): Promise<readonly Asked[]> =>
        (await inside(`cat ${FAULTS_DIR}/requests.jsonl 2>/dev/null || true`))
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Asked);
    const say = (when: "before" | "after") =>
        Promise.all(Object.entries(CASES).map(async ([name, { [when]: text }]) => (text === undefined ? undefined : call("POST", "/agent/steer", { conversationId: idOf(name), text }))));

    // Ends the daemon alone, and waits for the one its supervisor starts to be up. Answers the pids of both.
    const endDaemon = async (): Promise<readonly [string, string]> => {
        const daemon = `for p in /proc/[0-9]*; do case "$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)" in node\\ */opt/sandbox/dist/main.js*) echo \${p#/proc/}; break;; esac; done`;
        const dying = await inside(daemon);
        await inside(ending(dying));
        const next = await until(
            async () => {
                const pid = await inside(daemon);
                const health = await call<{ readonly boot?: { readonly ready?: boolean } }>("GET", "/health").catch(() => undefined);
                return pid !== "" && pid !== dying && health?.boot?.ready === true ? pid : undefined;
            },
            "the daemon after the one that ended",
            60_000,
        );
        return [dying, next];
    };

    // The agent of each turn that is held and at work, by the turn: its pid and when it started.
    const agents = async (): Promise<Record<string, string>> => {
        const lines = await inside(
            `for r in /run/intentic/held/*.json; do echo "$(grep -o 'held-[a-z]*-aaaa' "$r" | head -1) $(ps -o pid=,lstart= -p "$(grep -o '"agent":{"pid":[0-9]*' "$r" | grep -o '[0-9]*$')")"; done`,
        );
        return Object.fromEntries(lines.split("\n").map((line) => [line.split("-")[1]!, line.replace(/^\S+\s*/u, "")]));
    };

    // The rows a window shows: the output of each step, and what was said by whom. How long a turn took is said of one
    // over a minute, which a slow machine makes of any.
    const drawn = async (name: string): Promise<readonly string[]> => {
        const { messages } = await call<{ readonly messages: readonly TranscriptRow[] }>("GET", `/agents/${idOf(name)}/transcript`);
        return messages.slice(1).flatMap(({ role, text, tools = [] }) => [
            ...tools.map(({ content = [] }) => `$ ${content.map((part) => ("text" in part ? part.text : part.type)).join("")}`),
            ...(text === "" || (role === "notice" && text.startsWith("Took ")) ? [] : [role === "assistant" ? text : `${role}: ${text}`]),
        ]);
    };

    it("each goes on with the next daemon, and nothing is done, drawn or asked for twice", async () => {
        const names = Object.keys(CASES);
        await Promise.all(names.map((name) => call("POST", "/agent", { conversationId: idOf(name), prompt: `case:${name} please`, permissionMode: "bypassPermissions", ...CASES[name]!.turn })));
        await until(
            async () => {
                const reached = new Map((await asked()).map((step) => [step.case, step.step]));
                return names.every((name) => (reached.get(name) ?? -1) >= CASES[name]!.at) || undefined;
            },
            "every turn at the step it is to be caught at",
            60_000,
        );
        // Into the answer, the command or the card the step above opened.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await say("before");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const held = await agents();
        expect(Object.keys(held).toSorted()).toEqual(names.toSorted());
        const moved = names.filter((name) => CASES[name]!.moved === true);
        for (const name of moved) {
            await inside(`sed -i 's#"engine":"[^"]*"#"engine":"/opt/another/claude"#' $(grep -l ${idOf(name)} /run/intentic/held/*.json)`);
        }

        await endDaemon();
        // The daemon answers a moment before it has gone on with each turn. One it runs again instead is held up by nothing, and
        // may be over by the time it is looked at.
        const goesOn = names.filter((name) => !moved.includes(name));
        await until(async () => (await Promise.all(goesOn.map(summary))).every(({ run }) => run !== undefined) || undefined, "every turn gone on with", 60_000);
        // By the very agents that were at work, but for the one that could not be gone on with.
        const now = await until(async () => {
            const found = await agents();
            return moved.every((name) => found[name] !== held[name]) ? found : undefined;
        }, "the agent that was not gone on with ended");
        expect(names.filter((name) => now[name] !== held[name])).toEqual(moved);
        await say("after");
        // Taken by the daemon is not yet read by the agent: let go before it is, the step it was said in goes on without it.
        await until(async () => (await inside(`grep -l "steer:after" /history/conversations/*/held-*/in.log || true`)) || undefined, "what was said after handed to the agent");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        await inside(`touch ${FAULTS_DIR}/go`);
        for (const name of names) {
            const { answer } = CASES[name]!;
            if (answer !== undefined) {
                const card = await until(async () => (await summary(name)).chat?.offers?.find(({ kind }) => kind === "answer")?.id, `the card of ${name}`);
                await call("POST", "/agent/reply", { requestId: card, ...answer });
            }
        }
        await until(async () => (await Promise.all(names.map(summary))).every(({ run, status }) => run === undefined && status !== "interrupted") || undefined, "every turn over", 60_000);

        const steps = await asked();
        for (const name of names) {
            expect({ [name]: await drawn(name) }).toEqual({ [name]: [...CASES[name]!.rows] });
            expect({ [name]: steps.filter((step) => step.case === name).map(({ step }) => step) }).toEqual({ [name]: [...CASES[name]!.asked] });
            expect({ [name]: (await summary(name)).status }).toEqual({ [name]: "idle" });
        }
        expect(steps.findLast((step) => step.case === "steered")?.steers).toEqual(["steer:before", "steer:after"]);
        // Nothing of them is left: no agent, no holder, no record, no log.
        await until(async () => (await inside("pgrep -f '^[^ ]*intentic-run-holder' || true")) === "" || undefined, "every holder gone");
        // The daemon removes what a holder kept once that holder is gone.
        await until(
            async () => (await inside("ls /run/intentic/held; ls -d /history/conversations/*/held-* /history/conversations/*/running-* 2>/dev/null || true")) === "" || undefined,
            "every record and log gone",
        );
        // Six real turns over a daemon that takes seconds to come back, on a machine that may be building images beside it.
    }, 300_000);
});
