import type { ServerDocument } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { CiFailureSchema, type CiMainLine } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { AgentRun, Device, PipelinesDaemon, TranscriptRow } from "../daemon.js";
import { deviceReturned, presenceWatch } from "./device-return.js";
import { resetMainFixer } from "../main-fixer.js";
import { fixPushes, ownerStepSettled, ownerSteps, pushSettled } from "./owner-steps.js";
import type { Repair } from "../repair.js";
import { repairStore } from "../repair-store.js";

/* Main's fix agent whose latest turn ended on an owner step is set going again when a computer that step waited on comes
   back (device-return.ts): once that computer has stayed connected for the settle window, once per step, and never for
   a computer the step does not wait on. The jurek outage of 2026-12-08..09, as the backend heard it. */

const FIXER = "fix-web-41";
const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const STEP = "Owner step: on jurek, Intentic's engine was uninstalled: get Intentic's Docker engine running again, then re-run the Windows release smoke.";
const OFFLINE = `"jurek" is not connected right now: the device is asleep, offline, or its agent isn't running.`;

const card = (status: AgentSummary["status"]): AgentSummary => ({ id: FIXER, status, provider: "claude", harness: "native", attention: { ...NO_ATTENTION }, updatedAt: 1_000 });

// A document held in memory, as the backend's own record would hold it on disk.
const memoryDocument = <T>(fallback: () => T): ServerDocument<T> => {
    let value = fallback();
    return {
        read: async () => value,
        update: async (change) => (value = change(value)),
    };
};

const harness = async (computers: Readonly<Record<string, boolean>> = { jurek: false, rog: true }, turn: readonly TranscriptRow[] = []) => {
    const said: AgentRun[] = [];
    const agent = { now: card("idle") };
    const project: CiMainLine = { repo: "web", host: "github", project: "acme/web", branches: ["main"], named: false, concluded: [] };
    const daemon = unstubbed<PipelinesDaemon>("daemon", {
        mainLines: async () => [project],
        agent: async () => agent.now,
        latestTurn: async () => turn,
        devices: async () => Object.entries(computers).map(([hostId, online]) => unstubbed<Device>("device", { hostId, online })),
        say: async (run) => {
            said.push(run);
            agent.now = card("running");
            return { delivered: "started", run: `run-${said.length}` };
        },
    });
    const repair = unstubbed<Repair>("repair", {
        daemon,
        store: repairStore({ document: (_path, options) => memoryDocument(options.fallback) }),
        logger: { info: () => undefined, warn: () => undefined },
        repairOnLadder: async () => true,
        pushFixes: async () => false,
    });
    // Main failing, its fix agent on it since run 41.
    await repair.store.failure("web", "main", () =>
        CiFailureSchema.parse({
            since: 1,
            firstRunId: 41,
            runId: 41,
            count: 1,
            workflows: { "Windows release smoke": 41 },
            findings: [{ id: "smoke", source: "Windows release smoke", text: "smoke (windows)" }],
            decisions: [{ kind: "fix-up", conversationId: FIXER, at: 1, detail: "Run 41 failed smoke (windows)." }],
        }),
    );
    // Its turn ends on the step: idle, nothing changed.
    const endTurn = async (closing = STEP): Promise<void> => {
        agent.now = card("idle");
        await ownerStepSettled(repair, { conversationId: FIXER, run: `run-${said.length}`, closing, outcome: "done" });
    };
    // The backend's presence watch, each computer back handed on as the server hands it.
    const handed: Promise<void>[] = [];
    const presence = presenceWatch((device) => void handed.push(deviceReturned(repair, device)));
    // The settle window passes with nothing more heard.
    const settled = async (): Promise<void> => {
        await advanceTimersByTimeAsync(5 * 60_000);
        await Promise.all(handed);
    };
    return { repair, said, agent, endTurn, presence, settled };
};

beforeEach(() => {
    resetMainFixer();
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("the computer the owner step names comes back: one turn tells the agent the step may now be its own", async () => {
    const { repair, said, endTurn, presence, settled } = await harness();
    presence.heard(["rog"]);
    await endTurn();
    // The board reads the step, and nothing of what only the backend keeps.
    expect(await ownerSteps(repair)).toEqual([{ conversationId: FIXER, step: STEP.slice("Owner step: ".length), at: expect.any(Number) }]);

    presence.heard(["rog", "jurek"]);
    await settled();
    expect(said).toMatchObject([{ conversationId: FIXER, errand: "ci-fix-nudge", job: "pipeline-repair" }]);
    expect(said[0]?.prompt).toStartWith(`"jurek" is connected to this sandbox again`);
    expect(said[0]?.prompt).toContain(`Failing on main now: Windows release smoke ("smoke (windows)").`);
    expect(said[0]?.prompt).toEndWith(STEP.slice("Owner step: ".length));
});

// The computers a step waits on: the ones it names as a word of their own, and the ones its turn found away, less those
// connected as it ended (a restart of this sandbox redials every computer).
const FOUND_AWAY: TranscriptRow[] = [
    {
        role: "assistant",
        text: "Trying the host.",
        run: "run-0",
        tools: [{ id: "t1", name: "mcp__devices__run_command", category: "execute", status: "failed", content: [{ type: "text", text: OFFLINE }] }],
    },
];
test.each<[string, string, Readonly<Record<string, boolean>>, TranscriptRow[], string[]]>([
    ["one it names, in any case", "Start Docker Desktop on `Jurek`.", { jurek: false, omen: false }, [], ["jurek"]],
    ["none it names that is there", "on jurek, start Docker Desktop; rog is fine.", { jurek: false, rog: true }, [], ["jurek"]],
    [
        "the distro it names, not its computer",
        "on jurek::wsl:Ubuntu, restart the runner",
        { jurek: false, "jurek::wsl:Ubuntu": false },
        [],
        ["jurek::wsl:Ubuntu"],
    ],
    ["none whose name is part of a longer word", "report the progress on radarsu-server-2", { rog: false, "radarsu-server": false }, [], []],
    [
        "one the turn found away though the step does not name it",
        "get the Docker engine running on the runner host.",
        { jurek: false },
        FOUND_AWAY,
        ["jurek"],
    ],
])("a step waits on %s", async (_, step, computers, turn, away) => {
    const { repair, endTurn } = await harness(computers, turn);
    await endTurn(`Owner step: ${step}`);
    expect((await repair.store.ownerSteps())[FIXER]?.away).toEqual(away);
});

test("a flapping computer gives one turn: it must stay connected to count, and the step wakes the agent once", async () => {
    const { said, agent, endTurn, presence, settled } = await harness({ jurek: false, rog: true, omen: false });
    presence.heard(["rog"]);
    await endTurn();
    // jurek redials and drops inside the settle window, again and again: not back yet.
    for (let flap = 0; flap < 5; flap += 1) {
        presence.heard(["rog", "jurek", "omen"]);
        await advanceTimersByTimeAsync(60_000);
        presence.heard(["rog", "omen"]);
    }
    await settled();
    expect(said).toEqual([]);

    presence.heard(["rog", "jurek"]);
    await settled();
    expect(said).toHaveLength(1);
    // It flaps on after the agent's turn ends idle with the step still on file: no second turn.
    agent.now = { ...agent.now, status: "idle" };
    presence.heard(["rog"]);
    presence.heard(["rog", "jurek"]);
    await settled();
    expect(said).toHaveLength(1);

    // A later turn that ends on a step while jurek is away again is a new step, which jurek's next return wakes.
    presence.heard(["rog"]);
    await endTurn();
    presence.heard(["rog", "jurek"]);
    await settled();
    expect(said).toHaveLength(2);
});

// (2026-12-22) Kept beside the steps, for every fix agent: its branch is empty once it pushed.
test("the commit a fix agent's turn says it pushed is kept until a later turn says otherwise; a stopped turn and anybody else's say nothing", async () => {
    const { repair } = await harness();
    const settle = (closing: string, over: Partial<Parameters<typeof pushSettled>[1]> = {}) =>
        pushSettled(repair, { conversationId: "fix-web-50", closing, outcome: "done", ...over });
    await settle("Pushed: 0123abcd", { conversationId: "chat-about-lunch" });
    expect(await fixPushes(repair)).toEqual([]);
    await settle("Bumped it.\n\nPushed: 0123abcd");
    await settle("", { outcome: "stopped" });
    expect(await fixPushes(repair)).toEqual([{ conversationId: "fix-web-50", sha: "0123abcd", at: expect.any(Number) }]);
    await settle("Nothing here to push.");
    expect(await fixPushes(repair)).toEqual([]);
});
