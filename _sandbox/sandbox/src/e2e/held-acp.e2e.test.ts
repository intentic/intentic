import { dirname, join } from "node:path";
import type { ScriptedStep } from "@intentic/fake-model";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { e2eTier } from "@intentic/testing/e2e";
import { UNKNOWN_OUTCOME } from "../agent/run/held/asked-again.js";
import { until } from "../harness/e2e-harness.js";
import type { AcpResult, AcpStep } from "../runtimes/acp/__fixtures__/scripted-acp-process.js";
import { FAULTS_DIR, MODEL_PORT } from "./held-agents-model.testing.js";
import { HELD_UP, type HeldBox, nothingHeld, startHeldBox, without } from "./held-box.testing.js";

// What held-engines.e2e.test.ts proves of the engines with a protocol of their own, of the agents on the Agent Client
// Protocol: the daemon of a real sandbox killed with -9 under several conversations of one installed agent. Twice, since no one
// agent shows all of it: OpenCode's own ACP agent on a scripted model, whose program is real and which runs its commands
// itself, and the fake one (runtimes/acp/__fixtures__), which has the daemon run them as Devin's and Kimi's do. Each case is run
// a second time with nothing in its way, and the rows have to be the same.
const tier = e2eTier("ACP turns over a daemon that is killed (real container, a real and a fake agent)", { enabledBy: "INTENTIC_E2E" });

const WORDS = Array.from({ length: 60 }, (_word, n) => `word${String(n)}`).join(" ");
const ONCE = { kind: "permission", decision: "once" };
const PICK = { kind: "question", answers: { "Which one?": ["Blue"] } };
const OPTIONS = [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }];

// What a case did where a test can see it.
const ran = (name: string): string => `${FAULTS_DIR}/ran-${name}`;
// The daemon's own way to ask a person, as OpenCode has its model call the tools of its servers.
const QUESTIONS = { questions: [{ question: "Which one?", header: "Pick", options: OPTIONS }] };
const ASK = { call: { name: "execute", args: { code: `return await tools.ui.ask(${JSON.stringify(QUESTIONS)})` } } };
// Held for a person at every setting (sandbox-contract policy/safety-policy.ts), and it says that it ran.
const gated = (name: string): { readonly shell: string } => ({ shell: `rm -rf /history/nothing-here; echo ran >> ${ran(name)}; echo allowed` });

interface Case {
    readonly script: readonly (ScriptedStep & AcpStep)[];
    // The step the turn has to be at when the daemon dies.
    readonly at: number;
    // What it does by itself before the next daemon is there: gets to this step.
    readonly alone?: number;
    // Nothing holds it up from there on.
    readonly ends?: true;
    readonly turn?: Record<string, unknown>;
    readonly answer?: Record<string, unknown>;
    // The agent says that it makes a call on one way and makes it on another, so the daemon draws the call and the card it
    // puts up in either order, with nothing in its way as well.
    readonly eitherFirst?: true;
}

interface Agent {
    readonly id: string;
    readonly what: string;
    readonly config: { readonly command: string; readonly env?: string };
    readonly cases: Readonly<Record<string, Case>>;
    /** Those with a call that waits for a person, which writes to its file once it runs. */
    readonly gated: readonly string[];
    /** Those whose command ends by itself, its file written, while no daemon is there. */
    readonly finishes: readonly string[];
}

const OPENCODE_CONFIG = {
    provider: { fake: { npm: "@ai-sdk/openai-compatible", name: "Fake", options: { baseURL: `http://127.0.0.1:${String(MODEL_PORT)}/v1`, apiKey: "fake" }, models: { "fake-model": { name: "Fake" } } } },
    model: "fake/fake-model",
    permission: { shell: "ask", bash: "ask" },
};
const FAKE_AGENT = `${FAULTS_DIR}/fake-acp`;
const MOVED_AGENT = `${FAULTS_DIR}/moved/moved-acp`;

const AGENTS: readonly Agent[] = [
    {
        id: "opencode-acp",
        what: "OpenCode's own",
        config: { command: "opencode acp", env: `OPENCODE_CONFIG_CONTENT=${JSON.stringify(OPENCODE_CONFIG)}` },
        cases: {
            streaming: { script: [{ shell: "echo first" }, { text: `Starting. ${WORDS} END`, overMs: 4_000 }], at: 1 },
            command: { script: [{ shell: `echo begin; ${HELD_UP}; echo end` }, { shell: "echo next" }, { text: "Both ran." }], at: 0, turn: { isolated: true } },
            // A tool of the daemon's own, which waits for a person.
            question: { script: [ASK, { text: "Thanks." }], at: 0, answer: PICK, eitherFirst: true },
            // The agent's own way to ask one, a form.
            dialog: { script: [{ call: { name: "question", args: QUESTIONS } }, { text: "Thanks." }], at: 0, answer: PICK },
            permission: { script: [gated("permission"), { text: "Ran it." }], at: 0, answer: ONCE },
            approval: { script: [{ shell: "echo allowed" }, { text: "Ran it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
            ended: { script: [{ shell: `${HELD_UP}; echo alone` }, { text: "Finished by itself." }], at: 0, alone: 1, ends: true },
            gated: { script: [{ shell: `${HELD_UP}; echo alone` }, gated("gated"), { text: "Ran it once allowed." }], at: 0, alone: 1, answer: ONCE },
        },
        gated: ["permission", "gated"],
        finishes: [],
    },
    {
        id: "fake-acp",
        what: "the fake",
        config: { command: FAKE_AGENT },
        cases: {
            streaming: { script: [{ shell: "echo first" }, { text: `Starting. ${WORDS} END`, waits: true }], at: 1 },
            // Its commands run in terminals of the daemon's: one goes on past the next daemon, one ends before there is one.
            command: { script: [{ shell: `echo begin; ${HELD_UP}; echo end; echo ran >> ${ran("command")}` }, { shell: "echo next" }, { text: "Both ran." }], at: 0, turn: { isolated: true } },
            finishes: { script: [{ shell: `echo begin; ${HELD_UP}; echo ran >> ${ran("finishes")}; echo end; exit 3` }, { text: "It ended." }], at: 0, alone: 0, ends: true },
            form: { script: [{ form: true }, { text: "Shipping." }], at: 0, answer: { kind: "question", answers: { "How should I ship it?\n\nTarget": ["Staging"], "Notify the team": ["No"] } } },
            permission: { script: [gated("permission"), { text: "Ran it." }], at: 0, answer: ONCE },
            // The one before, by an agent that asks nothing: the daemon puts the command it is to run to the rules.
            unasked: { script: [{ ...gated("unasked"), unasked: true }, { text: "Ran it." }], at: 0, answer: ONCE },
            approval: { script: [{ shell: "echo allowed" }, { text: "Ran it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
            // By itself to its end, its process still there or gone as well.
            ended: { script: [{ shell: "echo first" }, { text: `Alone ${WORDS} END`, waits: true }], at: 1, alone: 2, ends: true },
            gone: { script: [{ shell: "echo first" }, { text: `Alone ${WORDS} END`, waits: true, exits: "answered" }], at: 1, alone: 2, ends: true },
            // By itself into a call that needs the daemon's word, asked for or not.
            gated: { script: [{ text: `Then ${WORDS} END`, waits: true }, gated("gated"), { text: "Ran it once allowed." }], at: 0, alone: 1, answer: ONCE },
            creates: { script: [{ text: `Then ${WORDS} END`, waits: true }, { ...gated("creates"), unasked: true }, { text: "Ran it once allowed." }], at: 0, alone: 1, answer: ONCE },
        },
        gated: ["permission", "unasked", "gated", "creates"],
        finishes: ["finishes"],
    },
];

// The turn of a case under the name it has where its daemon stops in order, and where nothing disturbs it.
const stopped = (name: string): string => `stop${name}`;
const calm = (name: string): string => `calm${name}`;
const plain = (name: string): string => name;

// What the rows say, without what differs from one run to the next: ids and times, and the point a message can be gone back to,
// which one said before the daemon went has lost.
const said = (rows: readonly TranscriptRow[]): unknown =>
    JSON.parse(
        JSON.stringify(
            rows.filter(({ noticeCode }) => noticeCode?.code !== "timeSpent"),
            (key, value: unknown) => (/^(id|run|rewindIndex|.*At|.*Id|.*Ms)$/u.test(key) ? undefined : value),
        ).replaceAll(/(?<=case:|ran-|go-|held-)(?:calm|stop)/gu, ""),
    );

// The same where it is chance which row a call is drawn in: what the rows are, and what was called.
const callsApart = (rows: readonly TranscriptRow[]): unknown => [said(rows.map(({ tools: _, ...row }) => row)), said(rows.flatMap(({ tools }) => (tools === undefined ? [] : [{ role: "assistant", text: "", tools }])))];

const linesOf = <T,>(text: string): readonly T[] =>
    text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T);

const boxWith = async (scripts: Readonly<Record<string, readonly (ScriptedStep & AcpStep)[]>>): Promise<HeldBox> => {
    const box = await startHeldBox("held-agents,held-engines", scripts);
    const { outputs } = await Bun.build({ entrypoints: [join(import.meta.dirname, "../runtimes/acp/__fixtures__/scripted-acp-process.ts")], target: "node", format: "esm", conditions: ["@intentic/src"] });
    await box.put(`${FAULTS_DIR}/acp-agent.mjs`, await outputs[0]!.text());
    for (const path of [FAKE_AGENT, MOVED_AGENT]) {
        await box.put(path, `#!/bin/sh\nexec node ${FAULTS_DIR}/acp-agent.mjs\n`);
        await box.inside(`chmod +x ${path}`);
    }
    await box.put(`${dirname(MOVED_AGENT)}/package.json`, JSON.stringify({ name: "moved-acp", version: "1.0.0" }));
    return box;
};

// The shield can cover no agent on this protocol, and refuses its turns until the owner trusts it.
const install = async (box: HeldBox, agents: Readonly<Record<string, Agent["config"]>>): Promise<void> => {
    for (const [id, config] of Object.entries(agents)) {
        await box.call("POST", "/capabilities", { id, kind: "agent", config });
    }
    const { policy } = await box.call<{ readonly policy: object }>("GET", "/privacy/shield");
    await box.call("POST", "/privacy/shield", { ...policy, trusted: Object.keys(agents) });
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const didRun = (box: HeldBox, name: string): Promise<string> => box.inside(`cat ${ran(name)} 2>/dev/null || true`);

describe.skipIf(!tier.runs).each(AGENTS)(`${tier.title}: $what`, ({ id, config, cases, gated: gates, finishes }) => {
    const names = Object.keys(cases);
    let box: HeldBox;

    beforeAll(async () => {
        box = await boxWith(Object.fromEntries(Object.entries(cases).flatMap(([name, { script }]) => [plain, stopped, calm].map((as) => [as(name), JSON.parse(JSON.stringify(script).replaceAll(ran(name), ran(as(name))))]))));
        await install(box, { [id]: config });
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    const each = async <T,>(of: readonly string[], what: (name: string) => T | Promise<T>): Promise<Record<string, T>> => Object.fromEntries(await Promise.all(of.map(async (name) => [name, await what(name)] as const)));
    const cardUp = async (name: string): Promise<boolean> => (await box.summary(name)).chat?.offers?.some(({ kind }) => kind === "answer") === true;

    // Every case under the name `as` gives it, from its first word to its end; `cut` is what comes between.
    const round = async (as: (name: string) => string, cut: () => Promise<void>): Promise<void> => {
        // A few at a time, since an agent that starts among many others misses its deadlines; those that go on by themselves
        // meanwhile go last.
        const waiting = names.toSorted((one, other) => Number(cases[one]!.alone !== undefined) - Number(cases[other]!.alone !== undefined));
        while (waiting.length > 0) {
            const some = waiting.splice(0, 3);
            await Promise.all(some.map((name) => box.start(as(name), { agent: id, ...cases[name]!.turn })));
            await box.reached(Object.fromEntries(some.map((name) => [as(name), cases[name]!.at])));
        }
        // Into the answer, the command or the card that step opened.
        await pause(2_500);
        await cut();
        await box.letGo(names.map(as));
        for (const name of names) {
            const { answer } = cases[name]!;
            if (answer !== undefined) {
                await box.answer(as(name), answer);
            }
        }
        await box.over(names.map(as));
    };

    // What a round has to come to, whatever came between: each case by all that shows it.
    const cameTo = async (as: (name: string) => string): Promise<Record<string, unknown>> => {
        const steps = await box.asked();
        const results = linesOf<AcpResult>(await box.inside(`cat ${FAULTS_DIR}/results.jsonl 2>/dev/null || true`));
        return each(names, async (name) => ({
            rows: (cases[name]!.eitherFirst === true ? callsApart : said)(await box.rows(as(name))),
            status: (await box.summary(as(name))).status,
            asked: steps.filter((step) => step.case === as(name)).map(({ step }) => step),
            results: results.filter((one) => one.case === as(name)).map(({ result }) => result),
            ran: await didRun(box, as(name)),
        }));
    };

    it.each([
        ["killed", "KILL", plain],
        ["stopped in order", "HUP", stopped],
    ] as const)("each goes on where its daemon is %s, and nothing is let through meanwhile", async (_how, signal, as) => {
        await round(as, async () => {
            const held = await box.agents();
            expect(Object.keys(held).toSorted()).toEqual(names.map(as).toSorted());
            const alone = names.filter((name) => cases[name]!.alone !== undefined);
            let unasked: Record<string, string> = {};
            let finished: Record<string, string> = {};
            await without(box, signal, async () => {
                await box.letGo(alone.map(as));
                await box.reached(Object.fromEntries(alone.map((name) => [as(name), cases[name]!.alone!])));
                await pause(4_000);
                unasked = await each(gates, (name) => didRun(box, as(name)));
                finished = await each(finishes, (name) => didRun(box, as(name)));
            });
            const nothing = Object.fromEntries(gates.map((name) => [name, ""]));
            expect(unasked).toEqual(nothing);
            expect(finished).toEqual(Object.fromEntries(finishes.map((name) => [name, "ran"])));

            // By the very agents that were at work, each its conversation's own; the turn of one nobody holds up may be over.
            const others = names.filter((name) => cases[name]!.ends !== true).map(as);
            await until(async () => (await Promise.all(others.map(box.summary))).every(({ run }) => run !== undefined) || undefined, "every turn gone on with");
            const now = await box.agents();
            expect(others.filter((name) => now[name] !== held[name])).toEqual([]);
            await until(async () => (await Promise.all(gates.map(as).map(cardUp))).every(Boolean) || undefined, "the card of each call that waits for one");
            expect(await each(gates, (name) => didRun(box, as(name)))).toEqual(nothing);
        });
        await nothingHeld(box);
        // A dozen turns over a daemon that takes seconds to come back, on a machine that may be building beside it.
    }, 300_000);

    it("and is drawn, asked and answered all it would have been with nothing in its way, once", async () => {
        await round(calm, async () => undefined);
        const undisturbed = await cameTo(calm);
        expect(await cameTo(plain)).toEqual(undisturbed);
        expect(await cameTo(stopped)).toEqual(undisturbed);
        expect(undisturbed).toMatchObject(Object.fromEntries([...gates, ...finishes].map((name) => [name, { ran: "ran", status: "idle" }])));
        expect(await each(names, async (name) => (await box.rows(name)).at(-1)?.text)).toEqual(Object.fromEntries(names.map((name) => [name, cases[name]!.script.at(-1)!.text])));
        // The same turns, on that machine.
    }, 300_000);

    it("and the next turn of one goes on with its session, in a process of its own", async () => {
        const { sessionId } = await box.summary("ended");
        await box.start("ended", { agent: id });
        await box.over(["ended"]);
        expect(sessionId).toBeDefined();
        expect((await box.summary("ended")).sessionId).toBe(sessionId);
        expect((await box.rows("ended")).filter(({ role }) => role === "notice")).toEqual([]);
        await nothingHeld(box);
        // One turn, on that machine.
    }, 60_000);
});

// A command told apart from every other in the box.
const LEFT = "sleep 98765";
const OTHERS: Readonly<Record<string, readonly AcpStep[]>> = {
    version: [{ shell: `${HELD_UP}; echo done` }, { text: "Ran again." }],
    died: [{ text: `Then ${WORDS} END`, waits: true, exits: "at once" }, { text: "Ran again." }],
    leaves: [{ shell: LEFT, leaves: true }, { text: "It runs.", waits: true }],
    lost: [{ shell: `echo ran >> ${ran("lost")}; ${HELD_UP}` }, { text: "Looked at it." }],
};

describe.skipIf(!tier.runs)(`${tier.title}: what is not gone on with`, () => {
    let box: HeldBox;

    beforeAll(async () => {
        box = await boxWith(OTHERS);
        await install(box, { "fake-acp": { command: FAKE_AGENT }, "moved-acp": { command: MOVED_AGENT } });
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    // One restart for all of it: past the second one in half an hour a cut turn waits for its person instead
    // (system/boot/restarts/boot-history.ts).
    it("an agent of another version, and one that died in its turn, are run again; a command nobody knows of is not", async () => {
        const names = ["version", "died", "lost"];
        await Promise.all(names.map((name) => box.start(name, { agent: name === "version" ? "moved-acp" : "fake-acp" })));
        await box.reached({ version: 0, died: 0, lost: 0 });
        await pause(2_500);
        const [agent = ""] = ((await box.agents())["version"] ?? "").split(" ");
        await without(box, "KILL", async () => {
            await box.inside(`sed -i 's/1.0.0/1.0.1/' ${dirname(MOVED_AGENT)}/package.json`);
            await box.letGo(["died"]);
            // What holds the command goes without a word, and its last is in no log.
            await box.inside("pkill -9 -f 'held-[l]ost-aaaa/.*/acpterm-'");
            await until(async () => ((await box.inside(`test -e ${FAULTS_DIR}/exited-died && echo gone || true`)) === "gone" ? true : undefined), "the agent that dies gone");
        });
        await until(async () => ((await box.asked()).filter((step) => step.case === "version").length > 1 ? true : undefined), "the turn run again", 60_000);
        expect(await box.inside(`ls -d /proc/${agent} 2>/dev/null || true`)).toBe("");
        await box.letGo(["version"]);
        await box.over(names);
        expect(await Promise.all(names.map(async (name) => (await box.rows(name)).at(-1)?.text))).toEqual(["Ran again.", expect.stringContaining("Ran again."), "Looked at it."]);
        const logs = await box.logs();
        expect(logs).toContain("its program moved to another version meanwhile");
        expect(logs).toContain("it was gone before its turn was over");
        expect(await didRun(box, "lost")).toBe("ran");
        expect(await box.inside(`grep '"case":"lost"' ${FAULTS_DIR}/results.jsonl`)).toContain(UNKNOWN_OUTCOME);
        await nothingHeld(box);
        // Three turns over a daemon that takes seconds to come back, on that machine.
    }, 200_000);

    it("a command its turn leaves running goes on after the turn, and ends with the agent it ran for", async () => {
        const runs = (): Promise<string> => box.inside(`pgrep -xf '${LEFT}' >/dev/null && echo runs || echo gone`);
        await box.start("leaves", { agent: "fake-acp" });
        await until(async () => ((await runs()) === "runs" ? true : undefined), "the command at work");
        await box.letGo(["leaves"]);
        await box.over(["leaves"]);
        // As long as its agent may take to go.
        await pause(4_000);
        expect(Object.keys(await box.agents())).not.toContain("leaves");
        expect(await runs()).toBe("runs");
        await box.call("DELETE", "/capabilities/fake-acp");
        await until(async () => ((await runs()) === "gone" ? true : undefined), "the command gone");
        await nothingHeld(box);
        // One turn, on that machine.
    }, 60_000);
});
