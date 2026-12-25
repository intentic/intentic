import { waitFor } from "@intentic/testing/bun";
import { HANDOVER, planEditorMove, startEditorMove } from "./editor-move.js";
import { collect, device, facts, fakeMoves, MOVE, MOVED, PLAN, READY, ROG, ROUTE, sendOf, SLUG, SOURCE_KEY, TARGET_KEY, WARM, Z440 } from "./move.testing.js";

// The editor's move is the CLI's gate and run without the card (move-gate.test.ts): what it adds is the plan's answer,
// the page's lines (private steps and keys never in them), `whenIdle` passed only between two warm computers, one move
// per sandbox, and the handover when the sandbox moved is the one answering.

const ASK = { slug: SLUG, to: "z440" };

describe("the plan a page shows before the press", () => {
    it("reads the source's size and touches nothing, estimating a cold move by its bytes and a warm one far under that", async () => {
        const { deps, sent } = fakeMoves();
        const cold = await planEditorMove(deps, ASK);
        expect(cold).toMatchObject({ ok: true, label: "translations", from: { hostId: "rog" }, to: { hostId: "z440" }, bytes: PLAN.bytes, warm: false, base: false, self: false, offlineMs: 586_000 });
        expect(sent.map(({ id, flow }) => [id, flow.op, flow.move?.stage])).toEqual([["rog", "move-out", "plan"]]);

        // The target still keeps a copy from an earlier move, which only the changes since cross onto.
        const target = device("z440", { facts: WARM, movedAway: [{ slug: SLUG, name: "translations", movedAt: 1, keepUntil: 2 }] });
        const warm = fakeMoves({ devices: async () => [{ ...ROG, facts: WARM }, target] });
        expect(await planEditorMove(warm.deps, ASK)).toMatchObject({ ok: true, warm: true, base: true, offlineMs: 120_000 });
    });

    it("refuses the sandbox answering it when the last move between the two needed the relay, which stops with it", async () => {
        const { deps, sent } = fakeMoves({ selfSlug: () => SLUG });
        expect(await planEditorMove(deps, ASK)).toMatchObject({ ok: true, self: true });
        deps.ledger.noteReach(ROUTE, false);
        sent.splice(0);
        expect(await planEditorMove(deps, ASK)).toMatchObject({ ok: false });
        expect(sent).toEqual([]);
        // Another sandbox can still relay it.
        expect(await planEditorMove({ ...deps, selfSlug: () => "sandbox-aaaaaaaaaaaa" }, ASK)).toMatchObject({ ok: true, self: false });
    });

    it("names the switch or update that would let a refused move go, and the computer it is on", async () => {
        const old = fakeMoves({ devices: async () => [ROG, device("z440", { facts: facts(["sandbox-move"]) })] });
        expect(await planEditorMove(old.deps, ASK)).toMatchObject({ ok: false, fix: { hostId: "z440", kind: "update-agent" } });
        const off = fakeMoves({ manages: async (card) => card !== "rog" });
        expect(await planEditorMove(off.deps, ASK)).toMatchObject({ ok: false, fix: { hostId: "rog", kind: "manage-sandboxes" } });
        expect(await planEditorMove(fakeMoves().deps, { slug: SLUG, to: "omen" })).toMatchObject({ ok: false, fix: { hostId: "omen", kind: "link-device" } });
        const offline = fakeMoves({ devices: async () => [ROG, device("z440", { online: false })] });
        expect(await planEditorMove(offline.deps, ASK)).toEqual({ ok: false, message: expect.stringContaining("z440 is not connected right now") });
    });
});

describe("the move a page streams", () => {
    it("relays each side's steps, never a key or a private step, and ends in the result with the sandbox free again", async () => {
        const { deps } = fakeMoves({}, MOVED);
        const lines = await collect(startEditorMove(deps, ASK));
        expect(lines).toContainEqual({ kind: "progress", side: "target", step: "receiving", done: 5, total: 10 });
        expect(lines).toContainEqual({ kind: "progress", side: "source", text: "copying intentic-history-x" });
        expect(lines.at(-1)).toMatchObject({ kind: "result", to: "z440" });
        const shown = JSON.stringify(lines);
        for (const hidden of [TARGET_KEY, SOURCE_KEY, `"ready"`, `"key"`, "handover"]) {
            expect(shown).not.toContain(hidden);
        }
        expect(deps.ledger.underWay(SLUG)).toBeUndefined();
    });

    it("passes whenIdle to the source only between two warm computers, never sending a field an older agent refuses", async () => {
        const warm = fakeMoves({ devices: async () => [{ ...ROG, facts: WARM }, { ...Z440, facts: WARM }] }, MOVED);
        await collect(startEditorMove(warm.deps, { ...ASK, whenIdle: true }));
        expect(sendOf(warm.sent)).toMatchObject({ stage: "send", whenIdle: true, listen: true });

        const mixed = fakeMoves({ devices: async () => [{ ...ROG, facts: WARM }, Z440] }, MOVED);
        const lines = await collect(startEditorMove(mixed.deps, { ...ASK, whenIdle: true }));
        expect(sendOf(mixed.sent)).not.toHaveProperty("whenIdle");
        expect(lines[0]).toMatchObject({ kind: "progress", side: "daemon" });
        expect(lines.at(-1)?.kind).toBe("result");
    });

    it("refuses a second move of a sandbox already moving, and runs the first to its end when its page stops reading", async () => {
        const go = Promise.withResolvers<void>();
        const { deps, sent } = fakeMoves(
            {},
            {
                ...MOVED,
                async *"move-prepare"() {
                    yield MOVE({ step: "pulling" });
                    await go.promise;
                    yield* MOVED["move-prepare"]();
                },
            },
        );
        const first = startEditorMove(deps, ASK);
        await first.next();
        await first.return(undefined);
        expect(await collect(startEditorMove(deps, ASK))).toEqual([{ kind: "error", message: expect.stringContaining("already moving from rog to z440") }]);
        go.resolve();
        await waitFor(() => expect(deps.ledger.underWay(SLUG)).toBeUndefined());
        expect(sent.map(({ flow }) => flow.op)).toContain("move-in");
    });

    it("says handover right before the source stops the sandbox answering, and moves it direct, never through its own relay", async () => {
        const { deps, sent, relays } = fakeMoves({ selfSlug: () => SLUG }, MOVED);
        const lines = await collect(startEditorMove(deps, ASK));
        const handover = lines.indexOf(HANDOVER);
        expect(lines[handover + 1]).toEqual({ kind: "progress", side: "source", step: "stopping" });
        expect(lines.filter((line) => line === HANDOVER)).toHaveLength(1);
        expect(sendOf(sent)).not.toHaveProperty("listen");
        expect(relays).toEqual([]);
    });

    it("refuses the sandbox answering when its computers cannot meet directly, with nothing stopped, and the next plan says so first", async () => {
        const { deps } = fakeMoves(
            { selfSlug: () => SLUG },
            {
                "move-prepare": () => [READY],
                "move-out:send": () => [MOVE({ step: "key", publicKey: SOURCE_KEY }), MOVE({ step: "unreachable" }), { kind: "error", message: "That move-out failed on this device." }],
            },
        );
        const lines = await collect(startEditorMove(deps, ASK));
        expect(lines).not.toContainEqual(HANDOVER);
        expect(lines.at(-1)).toEqual({ kind: "error", message: expect.stringContaining("Nothing was stopped") });
        expect(await planEditorMove(deps, ASK)).toMatchObject({ ok: false });
    });

    it("ends in the gate's refusal before anything runs", async () => {
        const refused = fakeMoves({ manages: async () => false });
        expect(await collect(startEditorMove(refused.deps, ASK))).toMatchObject([{ kind: "error" }]);
        expect(refused.sent).toEqual([]);
    });
});
