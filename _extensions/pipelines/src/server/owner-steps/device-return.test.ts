import type { ServerDocument } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { CiFailureSchema, type CiMainLine } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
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
const SETTLE_MS = 30;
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
    const presence = presenceWatch((device) => void handed.push(deviceReturned(repair, device)), SETTLE_MS);
    const settled = async (): Promise<void> => {
        await Bun.sleep(SETTLE_MS * 4);
        await Promise.all(handed);
    };
    return { repair, said, agent, endTurn, presence, settled };
};

beforeEach(() => resetMainFixer());

test("the computer the owner step names comes back: one turn tells the agent the step may now be its own", async () => {
    const { repair, said, endTurn, presence, settled } = await harness();
    presence.heard(["rog"]);
    await endTurn();
    expect((await repair.store.ownerSteps())[FIXER]?.away).toEqual(["jurek"]);
    // The board reads the step as it always did, and nothing of what only the backend keeps.
    expect(await ownerSteps(repair)).toEqual([{ conversationId: FIXER, step: STEP.slice("Owner step: ".length), at: expect.any(Number) }]);

    presence.heard(["rog", "jurek"]);
    await waitFor(() => expect(said).toHaveLength(1));
    await settled();

    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ conversationId: FIXER, errand: "ci-fix-nudge", job: "pipeline-repair" });
    expect(said[0]?.prompt).toStartWith(`"jurek" is connected to this sandbox again: it was away when your last turn ended on the owner step below`);
    expect(said[0]?.prompt).toContain(`Failing on main now: Windows release smoke ("smoke (windows)").`);
    expect(said[0]?.prompt).toEndWith(`--- the owner step your last turn ended on ---\n${STEP.slice("Owner step: ".length)}`);
    expect((await repair.store.ownerSteps())[FIXER]?.woke).toEqual({ device: "jurek", at: expect.any(Number) });
});

test("a computer the step does not wait on wakes nobody, nor one it names that was connected when it was said", async () => {
    const { said, endTurn, presence, settled } = await harness({ jurek: false, rog: true, omen: false });
    presence.heard(["rog"]);
    await endTurn("Owner step: on jurek, start Docker Desktop; rog is fine.");
    presence.heard(["rog", "omen"]);
    await settled();
    // rog drops and comes back (a restart of this sandbox redials every computer): the step named it, but it was there.
    presence.heard(["omen"]);
    presence.heard(["omen", "rog"]);
    await settled();
    expect(said).toEqual([]);
});

test("a computer the turn found not connected is waited on though the step does not name it", async () => {
    const turn: TranscriptRow[] = [
        { role: "assistant", text: "Trying the runner host.", run: "run-0", tools: [{ id: "t1", name: "mcp__devices__run_command", category: "execute", status: "failed", content: [{ type: "text", text: OFFLINE }] }] },
    ];
    const { said, endTurn, presence } = await harness({ jurek: false, rog: true }, turn);
    presence.heard(["rog"]);
    await endTurn("Owner step: get Intentic's Docker engine running again on the Windows runner host.");
    presence.heard(["rog", "jurek"]);
    await waitFor(() => expect(said).toHaveLength(1));
    expect(said[0]?.prompt).toStartWith(`"jurek" is connected to this sandbox again`);
});

test("a flapping computer gives one turn: it must stay connected to count, and the step wakes the agent once", async () => {
    const { said, agent, endTurn, presence, settled } = await harness();
    presence.heard(["rog"]);
    await endTurn();
    // jurek redials and drops inside the settle window, again and again: not back yet. (Frames back to back, so a loaded
    // machine's slow timers cannot let one connection outlast the window.)
    for (let flap = 0; flap < 5; flap += 1) {
        presence.heard(["rog", "jurek"]);
        presence.heard(["rog"]);
    }
    await settled();
    expect(said).toEqual([]);

    // It holds: one turn.
    presence.heard(["rog", "jurek"]);
    await waitFor(() => expect(said).toHaveLength(1));
    // It flaps on while the agent works, and after its turn ends idle with the step still on file: no second turn.
    presence.heard(["rog"]);
    presence.heard(["rog", "jurek"]);
    await settled();
    agent.now = { ...agent.now, status: "idle" };
    presence.heard(["rog"]);
    presence.heard(["rog", "jurek"]);
    await settled();
    expect(said).toHaveLength(1);

    // A later turn that ends on a step while jurek is away again is a new step, which jurek's next return wakes.
    presence.heard(["rog"]);
    await endTurn();
    presence.heard(["rog", "jurek"]);
    await waitFor(() => expect(said).toHaveLength(2));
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
