import type { ScriptedStep } from "@intentic/fake-model";
import { e2eTier } from "@intentic/testing/e2e";
import { switchScript } from "@intentic/testing/sandbox-box";
import { until } from "../harness/e2e-harness.js";
import { HELD_UP, type HeldBox, nothingHeld, startHeldBox } from "./held-box.testing.js";

// The daemon of a real sandbox killed with -9 while agents are at work, each caught at another moment, with the parts held
// outside it (agent/run/held). Every turn has to end as if nothing had happened: each step in its rows once, and the model
// asked for each once. The one thing that is asked again is an answer the model was in the middle of, which came through
// the daemon and broke off with it.
// The same over a release that netd switches the sandbox to (netd's switching.blood), which ends the daemon and starts another
// program's in the same container.
const tier = e2eTier("agents over a daemon that is killed (real container, real Claude Code, fake model)", { enabledBy: "INTENTIC_E2E" });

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

// Its own timeout, since a command naming none is given back still running after 20 s (bin/tmux-run), and a daemon on a busy
// machine takes about as long to come back.
const waitsFor = (command: string): ScriptedStep => ({ call: { name: "Bash", args: { command, timeout: 300_000 } } });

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
        script: [waitsFor(`echo begin; ${HELD_UP}; echo end`), { shell: "echo next" }, { text: "Both ran." }],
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
        script: [waitsFor(`${HELD_UP}; echo heard`), { text: "Heard both." }],
        at: 0,
        before: "steer:before please",
        after: "steer:after please",
        rows: ["$ heard", "user: steer:before please", "user: steer:after please", "Heard both."],
        asked: [0, 1],
    },
    moved: {
        script: [waitsFor(`${HELD_UP}; echo never`), { text: "Ran again." }],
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

describe.skipIf(!tier.runs).each(ENDS)(`${tier.title}: $how`, ({ parts, script: ending }) => {
    let box: HeldBox;

    beforeAll(async () => {
        box = await startHeldBox(parts, Object.fromEntries(Object.entries(CASES).map(([name, { script }]) => [name, script])));
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    const say = (when: "before" | "after") =>
        Promise.all(Object.entries(CASES).map(async ([name, { [when]: text }]) => (text === undefined ? undefined : box.steer(name, text))));

    // The rows a window shows: the output of each step, and what was said by whom. How long a turn took is said of one
    // over a minute, which a slow machine makes of any.
    const drawn = async (name: string): Promise<readonly string[]> =>
        (await box.rows(name)).slice(1).flatMap(({ role, text, tools = [] }) => [
            ...tools.map(({ content = [] }) => `$ ${content.map((part) => ("text" in part ? part.text : part.type)).join("")}`),
            ...(text === "" || (role === "notice" && text.startsWith("Took ")) ? [] : [role === "assistant" ? text : `${role}: ${text}`]),
        ]);

    it("each goes on with the next daemon, and nothing is done, drawn or asked for twice", async () => {
        const names = Object.keys(CASES);
        await Promise.all(names.map((name) => box.start(name, CASES[name]!.turn)));
        await box.reached(Object.fromEntries(names.map((name) => [name, CASES[name]!.at])));
        // Into the answer, the command or the card the step above opened.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await say("before");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const held = await box.agents();
        expect(Object.keys(held).toSorted()).toEqual(names.toSorted());
        const moved = names.filter((name) => CASES[name]!.moved === true);
        for (const name of moved) {
            await box.inside(`sed -i 's#"engine":"[^"]*"#"engine":"/opt/another/claude"#' ${box.record(name)}`);
        }

        const dying = await box.daemon();
        await box.inside(ending(dying));
        await box.nextDaemon(dying);
        // The daemon answers a moment before it has gone on with each turn. One it runs again instead is held up by nothing, and
        // may be over by the time it is looked at.
        const goesOn = names.filter((name) => !moved.includes(name));
        await until(async () => (await Promise.all(goesOn.map(box.summary))).every(({ run }) => run !== undefined) || undefined, "every turn gone on with", 60_000);
        // By the very agents that were at work, but for the one that could not be gone on with.
        const now = await until(async () => {
            const found = await box.agents();
            return moved.every((name) => found[name] !== held[name]) ? found : undefined;
        }, "the agent that was not gone on with ended");
        expect(names.filter((name) => now[name] !== held[name])).toEqual(moved);
        await say("after");
        // Taken by the daemon is not yet read by the agent: let go before it is, the step it was said in goes on without it.
        await until(async () => (await box.inside(`grep -l "steer:after" /history/conversations/*/held-*/in.log || true`)) || undefined, "what was said after handed to the agent");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        await box.letGo(names);
        for (const name of names) {
            const { answer } = CASES[name]!;
            if (answer !== undefined) {
                await box.answer(name, answer);
            }
        }
        await box.over(names);

        const steps = await box.asked();
        for (const name of names) {
            expect({ [name]: await drawn(name) }).toEqual({ [name]: [...CASES[name]!.rows] });
            expect({ [name]: steps.filter((step) => step.case === name).map(({ step }) => step) }).toEqual({ [name]: [...CASES[name]!.asked] });
            expect({ [name]: (await box.summary(name)).status }).toEqual({ [name]: "idle" });
        }
        expect(steps.findLast((step) => step.case === "steered")?.steers).toEqual(["steer:before", "steer:after"]);
        await nothingHeld(box);
        // Six real turns over a daemon that takes seconds to come back, on a machine that may be building images beside it.
    }, 300_000);
});
