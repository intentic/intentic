import { join } from "node:path";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { e2eTier } from "@intentic/testing/e2e";
import { UNKNOWN_OUTCOME } from "../agent/run/held/asked-again.js";
import { until } from "../harness/e2e-harness.js";
import type { StandInResult, StandInStep } from "../runtimes/cursor/cursor-sdk.testing.js";
import { FAULTS_DIR } from "./held-agents-model.testing.js";
import { HELD_UP, type HeldBox, nothingHeld, startHeldBox } from "./held-box.testing.js";

// What held-engines.e2e.test.ts proves of the engines with a CLI of their own, of Cursor, whose SDK is a library: the daemon of
// a real sandbox killed with -9 under turns whose SDK runs in this package's own process, on the pipes its holder keeps. The
// daemon, the holder, that process, its wire and the hook script are the shipped ones. The SDK is a stand-in
// (runtimes/cursor/cursor-sdk.testing.ts), since the real one runs nothing without an account. Each case is run a second time
// with nothing in its way, and the rows have to be the same.
const tier = e2eTier("Cursor turns over a daemon that is killed (real container, stand-in SDK)", { enabledBy: "INTENTIC_E2E" });

const SDK = "/opt/cursor-sdk/node_modules/@cursor/sdk";
const WORDS = Array.from({ length: 60 }, (_word, n) => `word${String(n)}`).join(" ");
const ONCE = { kind: "permission", decision: "once" };
const PICK = { kind: "question", answers: { "Which one?": ["Blue"] } };
const OPTIONS = [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }];
const ASK: StandInStep = { call: { name: "mcp__ui__ask", args: { questions: [{ question: "Which one?", header: "Pick", options: OPTIONS }] } } };

// Personal data to the shield: a national number, its check digit right.
const PESEL = "44051401359";

// What a case did where a test can see it.
const ran = (name: string): string => `${FAULTS_DIR}/ran-${name}`;
// Held for a person at every setting (sandbox-contract policy/safety-policy.ts), and it says that it ran.
const gated = (name: string): StandInStep => ({ shell: `rm -rf /history/nothing-here; echo ran >> ${ran(name)}; echo allowed` });

// Says whether a command sees the workspace as the daemon does or has a view of its own.
const WHERE = `[ "$(readlink /proc/self/ns/mnt)" = "$(readlink /proc/1/ns/mnt)" ] && echo shared || echo its own`;

interface Case {
    readonly script: readonly StandInStep[];
    // The step the turn has to be at when the daemon dies.
    readonly at: number;
    // The step it gets to by itself before the next daemon is there.
    readonly alone?: number;
    // Nothing holds it up from there on.
    readonly ends?: true;
    readonly turn?: Record<string, unknown>;
    readonly answer?: Record<string, unknown>;
    // Said into the turn with the daemon that dies, and with the one after it.
    readonly before?: string;
    readonly after?: string;
}

const CASES: Readonly<Record<string, Case>> = {
    streaming: { script: [{ shell: "echo first" }, { text: `Starting. ${WORDS} END`, waits: true }], at: 1 },
    // In a mount namespace of its own, which the agent is still in once another daemon has it.
    command: { script: [{ shell: `echo begin; ${HELD_UP}; ${WHERE}` }, { shell: WHERE }, { text: "Both ran." }], at: 0, turn: { isolated: true } },
    question: { script: [ASK, { text: "Thanks." }], at: 0, answer: PICK },
    // The owner's rules hold it, asked by beforeShellExecution.
    permission: { script: [gated("permission"), { text: "Ran it." }], at: 0, answer: ONCE },
    // A turn that puts each call to its person: a file, asked about by preToolUse, and a command.
    approval: { script: [{ write: { path: ran("approval"), text: "ran\n" } }, { text: "Wrote it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
    // One is said to the run once it has taken the one before.
    steered: { script: [{ shell: `${HELD_UP}; echo heard` }, { shell: "echo one" }, { text: "Heard both." }], at: 0, before: "steer:before please", after: "steer:after please" },
    // Said while the model talks its last, which hands it back: it is the turn's next prompt.
    late: { script: [{ text: `Last ${WORDS} words`, waits: true }], at: 0, before: "steer:late please" },
    // The shield masks on a new sandbox: what a command prints before and after, and a command that waits for its person with a
    // token in it, which is read back by the daemon that lets it run.
    masked: { script: [{ shell: `echo ${PESEL}; ${HELD_UP}; echo ${PESEL}` }, { text: "Read it." }], at: 0 },
    token: { script: [{ shell: `echo ${PESEL}` }, { shell: `rm -rf /history/nothing-here; echo "<token>" | tee -a ${ran("token")}` }, { text: "Used it." }], at: 1, answer: ONCE },
    // A server's tool called while no daemon is there, through the shield's proxy.
    server: { script: [{ text: `Then ${WORDS} END`, waits: true }, { mcp: { server: "inbox", tool: "list", args: {} } }, { text: "Asked it." }], at: 0, alone: 1, ends: true },
    // By itself to its end.
    ended: { script: [{ shell: "echo first" }, { text: `Alone ${WORDS} END`, waits: true }], at: 1, alone: 2, ends: true },
    // By itself into a call the owner's rules hold, and into one a person is asked about.
    gated: { script: [{ text: `Then ${WORDS} END`, waits: true }, gated("gated"), { text: "Ran it once allowed." }], at: 0, alone: 1, answer: ONCE },
    writes: { script: [{ text: `Then ${WORDS} END`, waits: true }, { write: { path: ran("writes"), text: "ran\n" } }, { text: "Wrote it once allowed." }], at: 0, alone: 1, turn: { permissionMode: "default" }, answer: ONCE },
};
const NAMES = Object.keys(CASES);
const GATED = ["permission", "approval", "token", "gated", "writes"];

// What the rows say, without what differs from one run to the next: ids and times, and the point a message can be gone back to,
// which one said before the daemon went has lost.
const said = (rows: readonly TranscriptRow[]): unknown =>
    JSON.parse(
        JSON.stringify(
            rows.filter(({ noticeCode }) => noticeCode?.code !== "timeSpent"),
            (key, value: unknown) => (/^(id|run|rewindIndex|.*At|.*Id|.*Ms)$/u.test(key) ? undefined : value),
        ).replaceAll(/(?<=case:|ran-|go-)(?:calm|stop)/gu, ""),
    );

const linesOf = <T,>(text: string): readonly T[] =>
    text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T);

/** The stand-in where the Cursor pack puts the SDK, and an account whose key opens nothing. */
const withStandIn = async (box: HeldBox): Promise<void> => {
    const { outputs } = await Bun.build({ entrypoints: [join(import.meta.dirname, "../runtimes/cursor/cursor-sdk.testing.ts")], target: "node", format: "esm" });
    const manifest = { name: "@cursor/sdk", version: "1.7.0", type: "module", exports: { ".": { import: "./index.js" } } };
    const account = { id: "stand-in", label: "Stand-in", apiKey: "stand-in", connectedAt: 1 };
    const put = (path: string, content: string): Promise<string> => box.inside(`mkdir -p "$(dirname ${path})" && echo ${Buffer.from(content).toString("base64")} | base64 -d > ${path}`);
    await put(`${SDK}/index.js`, await outputs[0]!.text());
    await put(`${SDK}/package.json`, JSON.stringify(manifest));
    await put("/work/.intentic/secrets/auth/cursor/stand-in.json", JSON.stringify(account));
};

/** Has the daemon end by `signal` and another take its place, with `alone` done in between. */
const without = async (box: HeldBox, signal: "KILL" | "HUP", alone: () => Promise<void>): Promise<void> => {
    // The next daemon is stopped as it starts, so the turns are alone for as long as they need.
    const dying = await box.daemon();
    await box.inside(`kill -${signal} ${dying}`);
    const next = await until(async () => {
        const pid = await box.daemon();
        return pid === "" || pid === dying ? undefined : pid;
    }, "the next daemon's process");
    await box.inside(`kill -STOP ${next}`);
    await alone();
    await box.inside(`kill -CONT ${next}`);
    await box.nextDaemon(dying);
};

const startTurn = (box: HeldBox, name: string, turn: Record<string, unknown> = {}): Promise<unknown> => box.start(name, { agent: "cursor", model: "auto", ...turn });
const didRun = (box: HeldBox, name: string): Promise<string> => box.inside(`cat ${ran(name)} 2>/dev/null || true`);

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The turn of a case under the name it has where its daemon stops in order, and where nothing disturbs it.
const stopped = (name: string): string => `stop${name}`;
const calm = (name: string): string => `calm${name}`;
const plain = (name: string): string => name;

// A tool of the daemon's own that does something: a script, which says that it began and is at it until the test lets it go. It
// may write nowhere but in the workspace.
const WORKED = "/work/worked";
const WORK = `import { appendFileSync, existsSync } from "node:fs"; appendFileSync("${WORKED}", "ran\\n"); while (!existsSync("${WORKED}-go")) { await new Promise((again) => setTimeout(again, 100)); }`;
const OTHERS: Readonly<Record<string, readonly StandInStep[]>> = {
    work: [{ call: { name: "mcp__code__run", args: { code: WORK } } }, { text: "Looked at it." }],
    version: [{ shell: `${HELD_UP}; echo done` }, { text: "Ran again." }],
};

describe.skipIf(!tier.runs)(tier.title, () => {
    let box: HeldBox;

    beforeAll(async () => {
        const scripts = Object.entries(CASES).flatMap(([name, { script }]) =>
            [plain, stopped, calm].map((as) => [as(name), JSON.parse(JSON.stringify(script).replaceAll(ran(name), ran(as(name))))]),
        );
        // SAFETY: the box writes the scripts out as they are, and what reads them here is the stand-in.
        const written = Object.fromEntries(scripts) as unknown as Parameters<typeof startHeldBox>[1];
        box = await startHeldBox("held-agents,held-engines", written);
        await withStandIn(box);
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    const each = async <T,>(names: readonly string[], of: (name: string) => T | Promise<T>): Promise<Record<string, T>> => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await of(name)] as const)));
    const whatRan = (names: readonly string[]): Promise<Record<string, string>> => each(names, (name) => didRun(box, name));
    const cardUp = async (name: string): Promise<boolean> => (await box.summary(name)).chat?.offers?.some(({ kind }) => kind === "answer") === true;
    const goneOnWith = (names: readonly string[]): Promise<true> => until(async () => (await Promise.all(names.map(box.summary))).every(({ run }) => run !== undefined) || undefined, "every turn gone on with");

    // Every case under the name `as` gives it, from its first word to its end; `cut` is what comes between.
    const round = async (as: (name: string) => string, cut: () => Promise<void>): Promise<void> => {
        const say = (when: "before" | "after"): Promise<unknown> => Promise.all(NAMES.map(async (name) => (CASES[name]![when] === undefined ? undefined : box.steer(as(name), CASES[name]![when]!))));
        await Promise.all(NAMES.map((name) => startTurn(box, as(name), CASES[name]!.turn)));
        await box.reached(Object.fromEntries(NAMES.map((name) => [as(name), CASES[name]!.at])));
        // Into the answer, the command or the card that step opened.
        await pause(2_000);
        await say("before");
        await pause(1_000);
        await cut();
        await say("after");
        await box.letGo(NAMES.map(as));
        await Promise.all(NAMES.map(async (name) => (CASES[name]!.answer === undefined ? undefined : box.answer(as(name), CASES[name]!.answer!))));
        await box.over(NAMES.map(as));
    };

    // What a round has to come to, whatever came between: each case by all that shows it.
    const cameTo = async (as: (name: string) => string): Promise<Record<string, unknown>> => {
        const steps = await box.asked();
        const prompts = linesOf<{ readonly agent: string; readonly prompt: string }>(await box.inside(`cat ${FAULTS_DIR}/prompts.jsonl`));
        const results = linesOf<StandInResult>(await box.inside(`cat ${FAULTS_DIR}/results.jsonl`));
        return each(NAMES, async (name) => {
            const agent = prompts.find(({ prompt }) => prompt.includes(`case:${as(name)} `))?.agent;
            return {
                rows: said(await box.rows(as(name))),
                status: (await box.summary(as(name))).status,
                prompts: prompts.filter((one) => one.agent === agent).map(({ prompt }) => prompt.replaceAll(as(name), name)),
                asked: steps.filter((step) => step.case === as(name)).map(({ step, steers }) => [step, steers]),
                results: results.filter((one) => one.case === as(name)).map(({ result }) => result),
                ran: await didRun(box, as(name)),
            };
        });
    };

    it.each([
        ["killed", "KILL", plain],
        ["stopped in order", "HUP", stopped],
    ] as const)("each goes on where its daemon is %s, and nothing is let through meanwhile", async (_how, signal, as) => {
        await round(as, async () => {
            const held = await box.agents();
            expect(Object.keys(held).toSorted()).toEqual(NAMES.map(as).toSorted());
            const alone = NAMES.filter((name) => CASES[name]!.alone !== undefined);
            const further = Object.fromEntries(alone.map((name) => [as(name), CASES[name]!.alone!]));
            let unasked: Record<string, string> = {};
            await without(box, signal, async () => {
                await box.letGo(alone.map(as));
                await box.reached(further);
                await pause(4_000);
                unasked = await whatRan(GATED.map(as));
            });
            const nothing = Object.fromEntries(GATED.map((name) => [as(name), ""]));
            expect(unasked).toEqual(nothing);

            // By the very agents that were at work; the turn of one nobody holds up may be over already.
            const others = NAMES.filter((name) => CASES[name]!.ends !== true).map(as);
            await goneOnWith(others);
            const now = await box.agents();
            expect(others.filter((name) => now[name] !== held[name])).toEqual([]);
            await until(async () => (await Promise.all(GATED.map(as).map(cardUp))).every(Boolean) || undefined, "the card of each call that waits for one");
            expect(await whatRan(GATED.map(as))).toEqual(nothing);
        });
        await nothingHeld(box);
        // Thirteen turns over a daemon that takes seconds to come back, on a machine that may be building beside it.
    }, 200_000);

    it("and is drawn, asked and told all it would have been with nothing in its way, once", async () => {
        await round(calm, async () => undefined);
        const undisturbed = await cameTo(calm);
        expect(await cameTo(plain)).toEqual(undisturbed);
        expect(await cameTo(stopped)).toEqual(undisturbed);
        expect(undisturbed).toMatchObject({
            streaming: { prompts: [expect.stringContaining("case:streaming please")], status: "idle" },
            // The one a run did not take is the prompt after it.
            late: { prompts: [expect.anything(), "steer:late please"] },
            steered: { asked: [[0, []], [1, ["steer:before please"]], [2, ["steer:before please", "steer:after please"]], [3, expect.anything()]] },
            server: { results: [{ status: "success" }] },
            command: { results: ["begin\nits own\n", "its own\n"].map((stdout) => ({ status: "success", value: expect.objectContaining({ stdout }) })) },
            token: { ran: PESEL },
            ...Object.fromEntries(["permission", "approval", "gated", "writes"].map((name) => [name, { ran: "ran" }])),
        });
        expect(await box.inside(`cat ${FAULTS_DIR}/results.jsonl`)).not.toContain(PESEL);
        // The same thirteen turns, on that machine.
    }, 200_000);
});

describe.skipIf(!tier.runs)(tier.title, () => {
    let box: HeldBox;

    beforeAll(async () => {
        // SAFETY: as above.
        box = await startHeldBox("held-agents,held-engines", OTHERS as unknown as Parameters<typeof startHeldBox>[1]);
        await withStandIn(box);
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    // The first restart of this sandbox: past the second one in half an hour a cut turn waits for its person instead
    // (system/boot/restarts/boot-history.ts).
    it("a turn on another version of the SDK is run again, its agent ended first", async () => {
        await startTurn(box, "version");
        await box.reached({ version: 0 });
        await pause(1_000);
        const [agent = ""] = ((await box.agents())["version"] ?? "").split(" ");
        await without(box, "KILL", async () => {
            await box.inside(`sed -i 's/"1.7.0"/"1.7.1"/' ${SDK}/package.json`);
        });
        await until(async () => ((await box.asked()).filter((step) => step.case === "version").length > 1 ? true : undefined), "the turn run again", 60_000);
        expect(await box.inside(`ls -d /proc/${agent} 2>/dev/null || true`)).toBe("");
        await box.letGo(["version"]);
        await box.over(["version"]);
        expect((await box.rows("version")).at(-1)?.text).toBe("Ran again.");
        expect(await box.logs()).toContain("Cursor moved to another version meanwhile");
        await nothingHeld(box);
        // One turn over a daemon that takes seconds to come back, on that machine.
    }, 100_000);

    it("a tool of the daemon's at work as it dies is not made again, and the agent hears that nobody knows what it did", async () => {
        await startTurn(box, "work");
        const worked = (): Promise<string> => box.inside(`cat ${WORKED} 2>/dev/null || true`);
        await until(async () => ((await worked()) === "ran" ? true : undefined), "the tool at work");
        await without(box, "KILL", async () => undefined);
        await box.over(["work"]);
        await box.inside(`touch ${WORKED}-go`);
        expect(await worked()).toBe("ran");
        expect(await box.inside(`grep '"case":"work"' ${FAULTS_DIR}/results.jsonl`)).toContain(UNKNOWN_OUTCOME);
        expect((await box.rows("work")).at(-1)?.text).toBe("Looked at it.");
        await nothingHeld(box);
        // One turn over a daemon that takes seconds to come back, on that machine.
    }, 100_000);
});
