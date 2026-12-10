import type { Device, DeviceFlowLine, DeviceSandbox, DeviceSandboxFlow, SandboxMoveLine } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { waitFor } from "@intentic/testing/bun";
import { HANDOVER, offlineEstimateMs, planEditorMove, startEditorMove } from "./editor-move.js";
import { createMoveLedger, type MoveGateDeps, type RelayEnd } from "./move-gate.js";

// The editor's move is the CLI's gate and run without the card: what it adds is the plan's answer (warm, base, self, the
// offline estimate, a refusal's fix), the page's lines (private steps and keys never in them), `whenIdle` passed only
// between two warm computers, one move per sandbox, and the handover when the sandbox moved is the one answering.

const MOVE = (step: Record<string, unknown>): DeviceFlowLine => ({ kind: "line", text: `intentic-move: ${JSON.stringify(step)}` });
const SLUG = "sandbox-850b3ad46a90";
const PLAN = { v: 1, slug: SLUG, bytes: 12_400_000_000, running: true };
const TARGET_KEY = "dGFyZ2V0LWtleQ";
const SOURCE_KEY = "c291cmNlLWtleQ";
const READY = MOVE({ step: "ready", publicKey: TARGET_KEY, listen: ["192.168.1.40:41234"], port: 41234 });

const COLD = ["sandbox-move", "sandbox-move-pq"];
const WARM = [...COLD, "sandbox-move-warm"];
const facts = (features: string[]): DeviceFacts => ({ os: "Arch Linux", arch: "x64", shell: "/bin/bash", home: "/home/radarsu", roots: ["/home/radarsu"], features });

const device = (hostId: string, over: Partial<Device> = {}): Device => ({
    key: hostId,
    label: hostId,
    hostId,
    card: hostId,
    machineId: `${hostId}-machine`,
    online: true,
    facts: facts(COLD),
    sandboxes: [],
    ...over,
});

const TRANSLATIONS: DeviceSandbox = { slug: SLUG, container: `intentic-sandbox-${SLUG}`, name: "translations", running: true, image: "ghcr.io/intentic/sandbox:stable" };
const ROG = device("rog", { sandboxes: [TRANSLATIONS] });
const Z440 = device("z440");

type Flows = Record<string, (flow: DeviceSandboxFlow) => DeviceFlowLine[] | AsyncIterable<DeviceFlowLine>>;

const planned = { "move-out:plan": () => [MOVE({ step: "plan", plan: PLAN }), { kind: "result", message: "planned" }] } satisfies Flows;

const fake = (over: Partial<MoveGateDeps> = {}, flows: Flows = {}) => {
    const sent: { readonly id: string; readonly flow: DeviceSandboxFlow }[] = [];
    const relays: [RelayEnd, RelayEnd][] = [];
    const deps: MoveGateDeps = {
        devices: async () => [ROG, Z440],
        manages: async () => true,
        selfSlug: () => "sandbox-aaaaaaaaaaaa",
        moveId: () => "0123456789abcdef",
        ledger: createMoveLedger(),
        async *runFlow(id, flow) {
            sent.push({ id, flow });
            const key = flow.op === "move-out" ? `move-out:${flow.move?.stage}` : flow.op;
            const table = new Map<string, Flows[string]>(Object.entries({ ...planned, ...flows }));
            yield* table.get(key)?.(flow) ?? [{ kind: "result", message: "done" }];
        },
        relay: async (from, to) => {
            relays.push([from, to]);
            return { close: async () => undefined };
        },
        ...over,
    };
    return { deps, sent, relays };
};

const ROUTE = { slug: SLUG, label: "translations", source: "rog", target: "z440" };

const collect = async (lines: AsyncGenerator<SandboxMoveLine>): Promise<SandboxMoveLine[]> => {
    const all: SandboxMoveLine[] = [];
    for await (const line of lines) {
        all.push(line);
    }
    return all;
};

const sendOf = (sent: readonly { readonly flow: DeviceSandboxFlow }[]) => sent.find(({ flow }) => flow.move?.stage === "send")?.flow.move;

describe("the plan a page shows before the press", () => {
    it("answers the size, both computers by name, and a cold move's offline estimate", async () => {
        const { deps, sent } = fake();
        expect(await planEditorMove(deps, { slug: SLUG, to: "z440" })).toEqual({
            ok: true,
            slug: SLUG,
            label: "translations",
            from: { hostId: "rog", name: "rog" },
            to: { hostId: "z440", name: "z440" },
            bytes: PLAN.bytes,
            running: true,
            warm: false,
            base: false,
            self: false,
            offlineMs: offlineEstimateMs(PLAN.bytes, false),
        });
        // Read-only: the source's plan, and nothing on the target.
        expect(sent.map(({ id, flow }) => [id, flow.op, flow.move?.stage])).toEqual([["rog", "move-out", "plan"]]);
    });

    it("says warm when both computers copy while it runs, and base when the target still keeps a copy from an earlier move", async () => {
        const target = device("z440", { facts: facts(WARM), movedAway: [{ slug: SLUG, name: "translations", movedAt: 1, keepUntil: 2 }] });
        const { deps } = fake({ devices: async () => [{ ...ROG, facts: facts(WARM) }, target] });
        expect(await planEditorMove(deps, { slug: SLUG, to: "z440" })).toMatchObject({ ok: true, warm: true, base: true, offlineMs: offlineEstimateMs(PLAN.bytes, true) });
    });

    it("estimates a cold move by its bytes and a warm one by a constant, both with the stop and the start", () => {
        expect(offlineEstimateMs(12_400_000_000, false)).toBe(496_000 + 90_000);
        expect(offlineEstimateMs(12_400_000_000, true)).toBe(30_000 + 90_000);
        expect(offlineEstimateMs(0, false)).toBe(90_000);
    });

    it("lets the page move the sandbox answering it, flagged self", async () => {
        const { deps } = fake({ selfSlug: () => SLUG });
        expect(await planEditorMove(deps, { slug: SLUG, to: "z440" })).toMatchObject({ ok: true, self: true });
    });

    it("refuses the sandbox answering it when the last move between the two needed the relay", async () => {
        const { deps, sent } = fake({ selfSlug: () => SLUG });
        deps.ledger.noteReach(ROUTE, false);
        const answer = await planEditorMove(deps, { slug: SLUG, to: "z440" });
        expect(answer).toMatchObject({ ok: false, message: expect.stringContaining("had to go through a sandbox's relay") });
        expect(sent).toEqual([]);
        // Another sandbox can still relay it.
        const other = fake();
        other.deps.ledger.noteReach(ROUTE, false);
        expect(await planEditorMove(other.deps, { slug: SLUG, to: "z440" })).toMatchObject({ ok: true, self: false });
    });

    it("names the computer and the update that fixes an agent too old to move", async () => {
        const { deps } = fake({ devices: async () => [ROG, device("z440", { facts: facts(["sandbox-move"]) })] });
        expect(await planEditorMove(deps, { slug: SLUG, to: "z440" })).toEqual({
            ok: false,
            message: expect.stringContaining("The agent on z440, or the ic it drives, is too old for the post-quantum channel"),
            fix: { hostId: "z440", kind: "update-agent" },
        });
    });

    it("names the switch that is off, in the CLI's sentence without the agent's command", async () => {
        const { deps } = fake({ manages: async (card) => card !== "rog" });
        const answer = await planEditorMove(deps, { slug: SLUG, to: "z440" });
        expect(answer).toEqual({
            ok: false,
            message: `"Manage sandboxes on this device" is off for rog, so this sandbox may not move sandboxes there.`,
            fix: { hostId: "rog", kind: "manage-sandboxes" },
        });
    });

    it("names the computer to link when the target is not one this sandbox reaches", async () => {
        const { deps } = fake();
        expect(await planEditorMove(deps, { slug: SLUG, to: "omen" })).toMatchObject({ ok: false, fix: { hostId: "omen", kind: "link-device" } });
    });

    it("refuses without a fix where no switch or update would do: an offline computer, the source's failed plan, a move under way", async () => {
        const offline = fake({ devices: async () => [ROG, device("z440", { online: false })] });
        expect(await planEditorMove(offline.deps, { slug: SLUG, to: "z440" })).toEqual({ ok: false, message: expect.stringContaining("z440 is not connected right now") });

        const failed = fake({}, { "move-out:plan": () => [{ kind: "error", message: "docker is not running" }] });
        expect(await planEditorMove(failed.deps, { slug: SLUG, to: "z440" })).toEqual({ ok: false, message: expect.stringContaining("docker is not running") });

        const busy = fake();
        busy.deps.ledger.claim({ ...ROUTE, target: "omen" });
        expect(await planEditorMove(busy.deps, { slug: SLUG, to: "z440" })).toEqual({ ok: false, message: expect.stringContaining("already moving from rog to omen") });
    });
});

const MOVED = {
    "move-prepare": () => [READY, MOVE({ step: "receiving", volume: "intentic-workspace-x", done: 5, total: 10 }), MOVE({ step: "moved" })],
    "move-out:send": () => [
        MOVE({ step: "key", publicKey: SOURCE_KEY }),
        MOVE({ step: "connected", via: "direct" }),
        MOVE({ step: "warm", done: 1, total: 2 }),
        { kind: "line", text: "copying intentic-history-x" },
        MOVE({ step: "stopping" }),
        MOVE({ step: "moved", to: "z440" }),
    ],
} satisfies Flows;

describe("the move a page streams", () => {
    it("relays each side's steps with the contract's fields only, never a key or a private step, and ends in the result", async () => {
        const { deps } = fake({}, MOVED);
        const lines = await collect(startEditorMove(deps, { slug: SLUG, to: "z440" }));
        expect(lines).toContainEqual({ kind: "progress", side: "target", step: "receiving", done: 5, total: 10 });
        expect(lines).toContainEqual({ kind: "progress", side: "source", step: "warm", done: 1, total: 2 });
        expect(lines).toContainEqual({ kind: "progress", side: "source", text: "copying intentic-history-x" });
        expect(lines.at(-1)).toEqual({ kind: "result", message: `"translations" now runs on z440.`, to: "z440" });
        const shown = JSON.stringify(lines);
        expect(shown).not.toContain(TARGET_KEY);
        expect(shown).not.toContain(SOURCE_KEY);
        expect(shown).not.toContain(`"ready"`);
        expect(shown).not.toContain(`"key"`);
        expect(shown).not.toContain("handover");
        expect(deps.ledger.underWay(SLUG)).toBeUndefined();
    });

    it("passes whenIdle to the source's send between two warm computers", async () => {
        const warm = facts(WARM);
        const { deps, sent } = fake({ devices: async () => [{ ...ROG, facts: warm }, { ...Z440, facts: warm }] }, MOVED);
        const lines = await collect(startEditorMove(deps, { slug: SLUG, to: "z440", whenIdle: true }));
        expect(sendOf(sent)).toMatchObject({ stage: "send", whenIdle: true, listen: true });
        expect(lines.filter((line) => line.kind === "progress" && line.side === "daemon")).toEqual([]);
    });

    it("ignores whenIdle where either computer lacks warm moves, and says so, never sending a field an older agent refuses", async () => {
        const { deps, sent } = fake({ devices: async () => [{ ...ROG, facts: facts(WARM) }, Z440] }, MOVED);
        const lines = await collect(startEditorMove(deps, { slug: SLUG, to: "z440", whenIdle: true }));
        expect(sendOf(sent)).not.toHaveProperty("whenIdle");
        expect(lines[0]).toEqual({ kind: "progress", side: "daemon", text: expect.stringContaining(`z440 cannot copy a sandbox while it runs yet`) });
        expect(lines.at(-1)?.kind).toBe("result");
    });

    it("refuses a second move of a sandbox already moving, and frees it once the first ends", async () => {
        const go = Promise.withResolvers<void>();
        const { deps } = fake(
            {},
            {
                ...MOVED,
                "move-prepare": () =>
                    (async function* () {
                        await go.promise;
                        yield* MOVED["move-prepare"]();
                    })(),
            },
        );
        const first = collect(startEditorMove(deps, { slug: SLUG, to: "z440" }));
        await waitFor(() => expect(deps.ledger.underWay(SLUG)).toEqual(ROUTE));
        expect(await collect(startEditorMove(deps, { slug: SLUG, to: "z440" }))).toEqual([
            { kind: "error", message: expect.stringContaining(`"translations" is already moving from rog to z440`) },
        ]);
        go.resolve();
        expect((await first).at(-1)?.kind).toBe("result");
        expect(deps.ledger.underWay(SLUG)).toBeUndefined();
    });

    it("runs to its end when the page stops reading", async () => {
        const { deps, sent } = fake({}, MOVED);
        const lines = startEditorMove(deps, { slug: SLUG, to: "z440" });
        await lines.next();
        await lines.return(undefined);
        await waitFor(() => expect(deps.ledger.underWay(SLUG)).toBeUndefined());
        expect(sent.map(({ flow }) => flow.op)).toContain("move-in");
        expect(sendOf(sent)).toMatchObject({ stage: "send", peer: TARGET_KEY });
    });

    it("says handover right before the source stops the sandbox answering, and moves it direct, never through its own relay", async () => {
        const { deps, sent, relays } = fake({ selfSlug: () => SLUG }, MOVED);
        const lines = await collect(startEditorMove(deps, { slug: SLUG, to: "z440" }));
        const handover = lines.indexOf(HANDOVER);
        expect(handover).toBeGreaterThan(-1);
        expect(lines[handover + 1]).toEqual({ kind: "progress", side: "source", step: "stopping" });
        expect(lines.filter((line) => line === HANDOVER)).toHaveLength(1);
        expect(sendOf(sent)).not.toHaveProperty("listen");
        expect(relays).toEqual([]);
    });

    it("refuses the sandbox answering when its computers cannot meet directly, with nothing stopped, and the next plan says so first", async () => {
        const { deps } = fake(
            { selfSlug: () => SLUG },
            {
                "move-prepare": () => [READY],
                "move-out:send": () => [
                    MOVE({ step: "key", publicKey: SOURCE_KEY }),
                    MOVE({ step: "unreachable" }),
                    { kind: "error", message: "That move-out failed on this device." },
                ],
            },
        );
        const lines = await collect(startEditorMove(deps, { slug: SLUG, to: "z440" }));
        expect(lines).not.toContainEqual(HANDOVER);
        expect(lines.at(-1)).toEqual({ kind: "error", message: expect.stringContaining("rog could not reach z440 directly") });
        expect(lines.at(-1)).toEqual({ kind: "error", message: expect.stringContaining("Nothing was stopped; it keeps running on rog.") });
        expect(await planEditorMove(deps, { slug: SLUG, to: "z440" })).toMatchObject({ ok: false, message: expect.stringContaining("had to go through a sandbox's relay") });
    });

    it("ends in the failure when the target cannot take it, and in the gate's refusal before anything runs", async () => {
        const failing = fake({}, { "move-prepare": () => [MOVE({ step: "failed", reason: "only 3.1 GB free" }), { kind: "error", message: "failed" }] });
        const lines = await collect(startEditorMove(failing.deps, { slug: SLUG, to: "z440" }));
        expect(lines.at(-1)).toEqual({ kind: "error", message: expect.stringContaining("z440 could not get ready to take \"translations\": only 3.1 GB free") });
        expect(sendOf(failing.sent)).toBeUndefined();

        const refused = fake({ manages: async () => false });
        expect(await collect(startEditorMove(refused.deps, { slug: SLUG, to: "z440" }))).toEqual([
            { kind: "error", message: `"Manage sandboxes on this device" is off for rog, so this sandbox may not move sandboxes there.` },
        ]);
        expect(refused.sent).toEqual([]);
    });
});
