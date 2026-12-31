import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { repoRoot } from "@intentic/constants/node";
import { type FakeModel, type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { capabilitiesDocument, fileCapabilitiesStore } from "../../../capabilities/capabilities-store.js";
import { testConfig } from "../../../env.config.testing.js";
import { privacyShieldDocument } from "../../../privacy/privacy-policy.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import { killIdentity, stillRuns } from "../../../sessions/held-files.js";
import { authRootOf } from "../../../state-paths.js";
import type { Order, State } from "./held-opencode-daemon.testing.js";
import type { ServerRecord } from "./server-record.js";

// Daemons killed with -9 over OpenCode turns that go on. The OpenCode is the real one, the holder is the real one, each daemon
// is a process of its own with the daemon's own composition (held-opencode-daemon.testing.ts), and the model is scripted
// (@intentic/fake-model), in this process. What is judged is what the record holds at the end, against the same turns over a
// daemon nobody touched. The whole daemon, its boot and its sweeps are e2e/held-agents.e2e.test.ts's.

const HOLDER = process.env["INTENTIC_RUN_HOLDER_BINARY"] ?? join(repoRoot(import.meta.url), "_sandbox/run-holder/dist-bin/intentic-run-holder");
const OPENCODE = "/usr/local/bin/opencode";
const built = requires(existsSync(HOLDER) && existsSync(OPENCODE), `the run holder's build at ${HOLDER} and the OpenCode CLI at ${OPENCODE}`, {
    absentOnCi: "the OpenCode CLI is a feature pack of the sandbox image, which the daemon's suites do not run in",
});

// Real servers and real daemons, each of which takes seconds to come up, and half a minute on a busy machine.
jest.setTimeout(300_000);
const SOON = { timeout: 120_000, interval: 50 };

type Step = ScriptedStep | ((request: ResponsesRequest) => ScriptedStep);

// What the model says in each case, by the `case:<name>` its prompt opens with: a step for each call answered so far.
const FORTY = Array.from({ length: 40 }, (_word, n) => `word${String(n)}`).join(" ");
// Waits for the test, once it said by its pid that it is there.
const until = (name: string): string => `echo $$ >> at-${name}; until [ -e go-${name} ]; do sleep 0.05; done`;
const saidIn = (request: ResponsesRequest): string => JSON.stringify(request.input);
const toolNamed = (request: ResponsesRequest, end: string): string => {
    const tools = (request as unknown as { readonly tools?: readonly { readonly function: { readonly name: string } }[] }).tools ?? [];
    return tools.find((tool) => tool.function.name.endsWith(end))?.function.name ?? `no ${end}`;
};
const QUESTION = "Which colour?";
const COLOURS = { questions: [{ question: QUESTION, header: "Colour", options: [{ label: "Red", description: "as a rose" }, { label: "Blue", description: "as the sea" }] }] };
const lastResult = (request: ResponsesRequest): string => JSON.stringify((request.input as readonly { readonly role?: string }[]).findLast(({ role }) => role === "tool"));

const SCRIPTS: Readonly<Record<string, readonly Step[]>> = {
    command: [{ shell: `echo before; ${until("command")}; echo after` }, { text: "The command ended." }],
    kept: [{ shell: `echo kept; ${until("kept")}; echo now` }, { text: "It was kept." }],
    stream: [{ text: FORTY, overMs: 12_000 }],
    permission: [{ shell: "echo allowed > allowed; cat allowed" }, { text: "It was allowed." }],
    question: [{ call: { name: "question", args: COLOURS } }, (request) => ({ text: lastResult(request).includes("Blue") ? "Blue it is." : "Nobody said." })],
    asked: [(request) => ({ call: { name: toolNamed(request, "_ui_ask"), args: COLOURS } }), (request) => ({ text: lastResult(request).includes("Blue") ? "Blue it is." : "Nobody said." })],
    steered: [
        { shell: `echo steer me; ${until("steered")}; echo steered` },
        (request) => ({ text: `Heard ${["first words", "second words"].map((words) => `${words} ${String(saidIn(request).split(words).length - 1)}x`).join(", ")}.` }),
    ],
    ending: [{ text: FORTY, overMs: 20_000 }],
    gated: [{ text: FORTY, shell: "echo ran >> ran-gated; cat ran-gated", overMs: 20_000 }, { text: "It ran." }],
    carded: [{ text: FORTY, shell: "echo ran >> ran-carded; cat ran-carded", overMs: 20_000 }, { text: "It ran." }],
};

const asks: { readonly name: string; readonly step: number; readonly said: string }[] = [];
const respond = (request: ResponsesRequest): ScriptedStep => {
    const said = saidIn(request);
    if (said.includes("weather in Paris")) {
        // The daemon's own look at what the endpoint can do (endpoints/endpoint-smoke.ts).
        return { call: { name: "get_weather", args: { city: "Paris" } } };
    }
    const name = /case:([a-z]+)/u.exec(said)?.[1] ?? "";
    const script = SCRIPTS[name] ?? [];
    const step = (request.input as readonly { readonly role?: string }[]).filter(({ role }) => role === "tool").length;
    asks.push({ name, step, said });
    const answer = script[Math.min(step, script.length - 1)] ?? { text: "nothing to say" };
    return typeof answer === "function" ? answer(request) : answer;
};

let model: FakeModel;
beforeAll(async () => {
    model = await startFakeModel({ respond });
});
afterAll(() => model.close());

const freePort = async (): Promise<number> => {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    server.close();
    return port;
};

const idOf = (name: string): string => `oc-${name}-aaaa`;

// One sandbox's folders, and the daemons over them one after another.
class Sandbox {
    private readonly daemons: ChildProcess[] = [];
    private orders = 0;

    private constructor(readonly dir: string) {}

    /** `shield`: the model's requests go through the daemon, as they do in a new sandbox; else straight to the model. */
    static async make({ shield }: { readonly shield: boolean }): Promise<Sandbox> {
        const dir = await mkdtemp(join(tmpdir(), "held-oc-"));
        const work = join(dir, "work");
        await mkdir(work, { recursive: true });
        await writeFile(join(dir, "port"), String(await freePort()));
        await fileCapabilitiesStore(join(work, capabilitiesDocument.path)).upsert({ id: "fake", kind: "endpoint", config: { baseUrl: `${model.baseUrl}/v1`, protocol: "openai" } });
        if (!shield) {
            const policy = join(authRootOf({ agentAuthDir: testConfig.agentAuthDir, workspaceRoot: work }), privacyShieldDocument.path);
            await mkdir(dirname(policy), { recursive: true });
            await writeFile(policy, JSON.stringify({ mode: "off" }), { mode: 0o600 });
        }
        const sandbox = new Sandbox(dir);
        open.push(sandbox);
        return sandbox;
    }

    /** Has the next daemon start these. */
    async turns(...turns: readonly ConversationTurn[]): Promise<void> {
        await writeFile(this.path("turns.json"), JSON.stringify(turns));
    }

    daemon(over: Readonly<Record<string, string>> = {}): ChildProcess {
        const child = spawn(process.execPath, ["--conditions=@intentic/src", join(import.meta.dirname, "held-opencode-daemon.testing.ts"), this.dir], {
            stdio: ["ignore", "ignore", "inherit"],
            cwd: this.dir,
            // Its own environment, not this one's: nothing of the sandbox the test runs in may reach it.
            env: {
                PATH: process.env["PATH"] ?? "",
                HOME: this.path("home"),
                BUN_INSTALL: process.env["BUN_INSTALL"] ?? join(homedir(), ".bun"),
                HISTORY_ROOT: this.path("history"),
                INTENTIC_ENGINES_DIR: this.path("engines"),
                INTENTIC_REBUILT_PARTS: "held-agents,held-engines",
                INTENTIC_HELD_DIR: this.path("held"),
                INTENTIC_RUN_HOLDER_BINARY: HOLDER,
                INTENTIC_AGENT_TMUX: "0",
                ...over,
            },
        });
        this.daemons.push(child);
        return child;
    }

    path(...names: readonly string[]): string {
        return join(this.dir, ...names);
    }

    text(...names: readonly string[]): Promise<string> {
        // not there yet
        return readFile(this.path(...names), "utf8").catch(() => "");
    }

    /** Lets the command of a case that waits go on. */
    async let(...names: readonly string[]): Promise<void> {
        await Promise.all(names.map((name) => writeFile(this.path("work", `go-${name}`), "")));
    }

    /** The shell of a case that waits, once it does: each that ever did. */
    async waits(name: string): Promise<readonly number[]> {
        return waitFor(async () => {
            const pids = (await this.text("work", `at-${name}`)).split("\n").filter(Boolean).map(Number);
            expect(pids.length, `${name}'s command`).toBeGreaterThan(0);
            return pids;
        }, SOON);
    }

    /** The steps of a case the model was asked for from here, in order. */
    steps(name: string): readonly number[] {
        return asks.filter((ask) => ask.name === name && ask.said.includes(this.dir)).map(({ step }) => step);
    }

    /** What a turn that is over leaves of itself: nothing. */
    async leaves(): Promise<readonly string[]> {
        const logs = await Promise.all((await readdir(this.path("history/conversations"))).map((id) => readdir(this.path("history/conversations", id))));
        return [...(await readdir(this.path("held"))).filter((name) => name !== "opencode"), ...logs.flat().filter((name) => /^(held|running)-/u.test(name))];
    }

    async state(daemon: ChildProcess): Promise<State | undefined> {
        const text = await this.text("state.json");
        const state = text === "" ? undefined : (JSON.parse(text) as State);
        return state?.pid === daemon.pid ? state : undefined;
    }

    async order(order: Order): Promise<void> {
        this.orders += 1;
        const part = this.path("do", "part");
        await writeFile(part, JSON.stringify(order));
        await rename(part, this.path("do", `${String(this.orders).padStart(4, "0")}.json`));
    }

    async server(): Promise<ServerRecord> {
        return JSON.parse(await this.text("held/opencode/server.json")) as ServerRecord;
    }

    /** The id of the card a conversation has up. */
    card(name: string, daemon: ChildProcess): Promise<string> {
        return waitFor(async () => {
            const card = (await this.state(daemon))?.running[idOf(name)]?.[0];
            expect(card, `${name}'s card`).toBeDefined();
            return card!.requestId;
        }, SOON);
    }

    /** What the turn has drawn so far, as it is on disk. */
    async drawn(name: string): Promise<string> {
        const dir = join("history/conversations", idOf(name));
        const files = await readdir(this.path(dir)).catch(() => []);
        return (await Promise.all(files.filter((file) => file.startsWith("running-")).map((file) => this.text(dir, file)))).join("");
    }

    /** What the server said while the turn was recorded, whoever's session it was about. */
    async taped(name: string): Promise<string> {
        const dir = join("history/conversations", idOf(name));
        const folders = await readdir(this.path(dir)).catch(() => []);
        return (await Promise.all(folders.filter((folder) => folder.startsWith("held-")).map((folder) => this.text(dir, folder, "out.log")))).join("");
    }

    async draws(name: string, words: string): Promise<void> {
        await waitFor(async () => expect(await this.drawn(name), `${name}'s rows`).toContain(words), SOON);
    }

    async over(daemon: ChildProcess, ...names: readonly string[]): Promise<void> {
        await waitFor(async () => {
            const state = await this.state(daemon);
            expect(state?.recovered).toBe(true);
            expect(names.filter((name) => state?.running[idOf(name)] !== undefined || !existsSync(this.path(`rows-${idOf(name)}.json`)))).toEqual([]);
        }, SOON);
    }

    /** A conversation's rows without what no two runs share: ids, instants and this sandbox's folder. */
    async rows(name: string): Promise<readonly TranscriptRow[]> {
        const calls = new Map<string, string>();
        const text = (await this.text(`rows-${idOf(name)}.json`)).replaceAll(this.dir, "DIR").replace(/\bcall_\d+/gu, (id) => {
            calls.set(id, calls.get(id) ?? `call ${String(calls.size)}`);
            return calls.get(id)!;
        });
        const rows = JSON.parse(text, (key, value: unknown) => (OF_ONE_RUN.has(key) ? undefined : value)) as readonly TranscriptRow[];
        return rows.filter((row) => !timed(row));
    }

    log(): Promise<string> {
        return this.text("daemon.log");
    }

    async close(): Promise<void> {
        for (const daemon of this.daemons) {
            daemon.kill("SIGKILL");
        }
        const server = await this.server().catch(() => undefined);
        killIdentity(server?.holder);
        killIdentity(server?.relay);
        for (const name of await readdir(this.path("held")).catch(() => [])) {
            if (name.endsWith(".json")) {
                killIdentity((JSON.parse(await this.text("held", name)) as Pick<ServerRecord, "holder">).holder);
            }
        }
        await rm(this.dir, { recursive: true, force: true });
    }
}
const OF_ONE_RUN: ReadonlySet<string> = new Set(["sentAt", "openedAt", "saidAt", "startedAt", "endedAt", "messageId", "checkpointId", "run", "rowId", "durationMs", "stoppedAt", "requestId"]);
// Where a long turn's time went, which no two share.
const timed = ({ noticeCode }: TranscriptRow): boolean => noticeCode?.code === "timeSpent";

const open: Sandbox[] = [];
afterEach(async () => {
    asks.length = 0;
    if (process.env["KEEP_HELD_TEST"] === undefined) {
        await Promise.all(open.splice(0).map((sandbox) => sandbox.close()));
    }
});

const kill = async (daemon: ChildProcess): Promise<void> => {
    const gone = once(daemon, "exit");
    daemon.kill("SIGKILL");
    await gone;
};

const timesIn = (text: string, part: string): number => text.split(part).length - 1;

const runs = (pid: number): boolean => existsSync(`/proc/${String(pid)}`);

const turnOf = (name: string, over: Partial<ConversationTurn> = {}): ConversationTurn =>
    ({ conversationId: idOf(name), prompt: `case:${name} please`, agent: endpointProvider("fake"), harness: "opencode", model: "fake-model", permissionMode: "bypassPermissions", ...over }) as ConversationTurn;

test.skipIf(!built.runs)(built.title("turns go on over a daemon killed with -9, and draw what they would have"), async () => {
    const waiting = ["command", "permission", "question", "asked", "steered"];
    // Started once the others are where the daemon is to meet its end, since an answer waits for nobody.
    const names = [...waiting, "stream"];
    const carded = ["permission", "question", "asked"];
    const turns = waiting.map((name) => turnOf(name, name === "permission" ? { permissionMode: "default" } : {}));
    const answer = async (sandbox: Sandbox, daemon: ChildProcess): Promise<void> => {
        const [permission = "", ...questions] = await Promise.all(carded.map((name) => sandbox.card(name, daemon)));
        await sandbox.order({ kind: "reply", reply: { kind: "permission", requestId: permission, decision: "once" } });
        for (const requestId of questions) {
            await sandbox.order({ kind: "reply", reply: { kind: "question", requestId, answers: { [QUESTION]: ["Blue"] } } });
        }
    };
    const steer = async (sandbox: Sandbox, text: string): Promise<void> => {
        await sandbox.order({ kind: "steer", conversationId: idOf("steered"), text });
        // The session has it, so it is heard before the answer to the command.
        await waitFor(async () => expect(timesIn(await sandbox.taped("steered"), `"text":"${text}"`)).toBeGreaterThan(0), SOON);
    };
    const [calm, cut] = await Promise.all([Sandbox.make({ shield: true }), Sandbox.make({ shield: true })]);
    const undisturbed = async (): Promise<void> => {
        await calm.turns(...turns);
        const daemon = calm.daemon();
        await answer(calm, daemon);
        await calm.waits("steered");
        await steer(calm, "first words");
        await steer(calm, "second words");
        await calm.order({ kind: "start", turn: turnOf("stream") });
        await calm.let("command", "steered");
        await calm.over(daemon, ...names);
    };
    const disturbed = async (): Promise<void> => {
        await cut.turns(...turns);
        const first = cut.daemon();
        const up = await Promise.all(carded.map((name) => cut.card(name, first)));
        await Promise.all([cut.waits("command"), cut.waits("steered")]);
        await steer(cut, "first words");
        await cut.order({ kind: "start", turn: turnOf("stream") });
        await cut.draws("stream", "word3 ");
        const server = await cut.server();
        await kill(first);
        // It goes on with nobody there.
        await cut.let("command");
        const second = cut.daemon();
        // The same cards, on the same server.
        expect(await Promise.all(carded.map((name) => cut.card(name, second)))).toEqual(up);
        expect(await cut.server()).toEqual(server);
        await answer(cut, second);
        await steer(cut, "second words");
        await cut.let("steered");
        await cut.over(second, ...names);
    };
    await Promise.all([undisturbed(), disturbed()]);
    for (const name of names) {
        // Where a message said to the first daemon can be rewound to went with it (sessions/turn-transcript.ts).
        const rows = (await calm.rows(name)).map((row) => (row.text === "first words" ? { ...row, rewindIndex: undefined } : row));
        expect({ [name]: await cut.rows(name) }).toEqual({ [name]: rows });
    }
    expect(JSON.stringify(await cut.rows("steered"))).toContain("Heard first words 1x, second words 1x.");
    expect(JSON.stringify(await cut.rows("asked"))).toContain("Blue it is.");
    // Each command ran once, and only the answer that streamed through the daemon was asked for again.
    expect([await cut.waits("command"), await cut.waits("steered")].map((pids) => pids.length)).toEqual([1, 1]);
    expect(names.filter((name) => name !== "stream" && cut.steps(name).join(",") !== calm.steps(name).join(","))).toEqual([]);
    expect(await cut.leaves()).toEqual([]);
});

test.skipIf(!built.runs)(built.title("turns whose model is asked past the daemon go on with none there, up to the first thing the owner's rules are asked about"), async () => {
    const names = ["ending", "gated", "carded"];
    const turns = names.map((name) => turnOf(name, name === "carded" ? { permissionMode: "default" } : {}));
    const allow = async (sandbox: Sandbox, daemon: ChildProcess): Promise<void> =>
        sandbox.order({ kind: "reply", reply: { kind: "permission", requestId: await sandbox.card("carded", daemon), decision: "once" } });
    const [calm, cut] = await Promise.all([Sandbox.make({ shield: false }), Sandbox.make({ shield: false })]);
    const ran = (name: string): Promise<string> => cut.text("work", `ran-${name}`);
    const undisturbed = async (): Promise<void> => {
        await calm.turns(...turns);
        const daemon = calm.daemon();
        await allow(calm, daemon);
        await calm.over(daemon, ...names);
    };
    const disturbed = async (): Promise<void> => {
        await cut.turns(...turns);
        const first = cut.daemon();
        await Promise.all(names.map((name) => cut.draws(name, "word3 ")));
        await kill(first);
        // One turn ends with nobody there, and the other two come to their call.
        await waitFor(async () => {
            const said = await cut.taped("ending");
            expect([timesIn(said, `"type":"session.execution.succeeded"`), timesIn(said, `"type":"session.tool.called"`)]).toEqual([1, 2]);
        }, SOON);
        // Long enough for a call nothing held to have run.
        await sleep(3_000);
        expect([await ran("gated"), await ran("carded")]).toEqual(["", ""]);
        const second = cut.daemon();
        const card = await cut.card("carded", second);
        expect(await ran("carded")).toBe("");
        await cut.order({ kind: "reply", reply: { kind: "permission", requestId: card, decision: "once" } });
        await cut.over(second, ...names);
        expect([await ran("gated"), await ran("carded")]).toEqual(["ran\n", "ran\n"]);
    };
    await Promise.all([undisturbed(), disturbed()]);
    for (const name of names) {
        expect({ [name]: await cut.rows(name) }).toEqual({ [name]: await calm.rows(name) });
        expect({ [name]: cut.steps(name) }).toEqual({ [name]: calm.steps(name) });
    }
    expect(await cut.leaves()).toEqual([]);
});

test.skipIf(!built.runs)(built.title("a daemon stopped in order leaves the server and its turns to the next one"), async () => {
    const sandbox = await Sandbox.make({ shield: true });
    await sandbox.turns(turnOf("command"));
    const first = sandbox.daemon();
    const [shell = 0] = await sandbox.waits("command");
    const server = await sandbox.server();
    const gone = once(first, "exit");
    await sandbox.order({ kind: "stop" });
    expect(await gone).toEqual([0, null]);
    expect([stillRuns(server.agent), runs(shell)]).toEqual([true, true]);
    const second = sandbox.daemon();
    await waitFor(async () => expect((await sandbox.state(second))?.recovered).toBe(true), SOON);
    await sandbox.let("command");
    await sandbox.over(second, "command");
    expect(await sandbox.waits("command")).toEqual([shell]);
    expect(await sandbox.server()).toEqual(server);
    expect(JSON.stringify(await sandbox.rows("command"))).toContain("The command ended.");
    expect(await sandbox.leaves()).toEqual([]);
});

const NOT_GONE_ON = "not gone on with";

// What became of the command's turn where it ran again, as every cut turn does without the switch: in the session it had,
// whose command ended with its agent.
const ranAgain = async (sandbox: Sandbox) => {
    const rows = JSON.stringify(await sandbox.rows("command"));
    return { said: timesIn(rows, "case:command please"), resumed: timesIn(rows, `"code":"resumed"`), ended: timesIn(rows, "The command ended."), steps: sandbox.steps("command") };
};

test.skipIf(!built.runs)(built.title("a server of another version is ended with everything on it, and its turn runs again"), async () => {
    const sandbox = await Sandbox.make({ shield: true });
    await sandbox.turns(turnOf("command"));
    const first = sandbox.daemon();
    const [shell = 0] = await sandbox.waits("command");
    const server = await sandbox.server();
    await kill(first);
    await writeFile(sandbox.path("held/opencode/server.json"), JSON.stringify({ ...server, program: "/opt/opencode-1:1:1" }));
    const second = sandbox.daemon();
    await sandbox.over(second, "command");
    expect([stillRuns(server.agent), runs(shell)]).toEqual([false, false]);
    expect(await ranAgain(sandbox)).toEqual({ said: 1, resumed: 1, ended: 1, steps: [0, 1] });
    expect((await sandbox.log()).split("\n").filter((line) => line.includes(NOT_GONE_ON) && line.includes("another version"))).toHaveLength(1);
});

test.skipIf(!built.runs)(built.title("a turn whose record of the session is lost has it ended first and runs again, while another on the same server goes on"), async () => {
    const sandbox = await Sandbox.make({ shield: true });
    await sandbox.turns(turnOf("command"), turnOf("kept"));
    const first = sandbox.daemon();
    const [[lost = 0], [kept = 0]] = await Promise.all([sandbox.waits("command"), sandbox.waits("kept")]);
    const server = await sandbox.server();
    await kill(first);
    for (const name of await readdir(sandbox.path("held"))) {
        const record = name.endsWith(".json") ? (JSON.parse(await sandbox.text("held", name)) as { readonly conversationId: string; readonly holder: ServerRecord["holder"] }) : undefined;
        if (record?.conversationId === idOf("command")) {
            killIdentity(record.holder);
        }
    }
    const second = sandbox.daemon();
    await sandbox.over(second, "command");
    expect([runs(lost), runs(kept)]).toEqual([false, true]);
    expect(await ranAgain(sandbox)).toEqual({ said: 1, resumed: 1, ended: 1, steps: [0, 1] });
    await sandbox.let("kept");
    await sandbox.over(second, "kept");
    expect(await sandbox.waits("kept")).toEqual([kept]);
    expect(await sandbox.server()).toEqual(server);
    expect(JSON.stringify(await sandbox.rows("kept"))).toContain("It was kept.");
    expect((await sandbox.log()).split("\n").filter((line) => line.includes(NOT_GONE_ON))).toHaveLength(1);
});
