import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { PI } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import { withFileNote } from "../../sessions/vocabulary/attachment-note.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { conversationTainted } from "../../guard/turn-taint.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { EXECUTE_PROMPT, PLAN_PREAMBLE } from "./plan-mode.js";
import { textPlanTurn, vendorTurn } from "./vendor-turn.js";

// Where a turn here parks its plan card: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

const request = (
    over: { readonly conversationId?: string; readonly attachments?: readonly string[]; readonly permissionMode?: PermissionMode } = {},
): Pick<AgentRequest, "spec" | "policy" | "hooks" | "signal"> => ({
    spec: {
        prompt: "tidy the parser",
        cwd: "/w",
        sessionId: "s-0",
        ...(over.conversationId === undefined ? {} : { conversationId: over.conversationId }),
        ...(over.attachments === undefined ? {} : { attachments: over.attachments }),
    },
    // `rulebook: "none"` marks the turn tainted for its whole life, so the gate's release is visible from outside.
    policy: { rulebook: "none", ...(over.permissionMode === undefined ? {} : { permissionMode: over.permissionMode }) },
    hooks: { cards },
    signal: new AbortController().signal,
});

// Drains a turn, approving each plan card once its frame has gone out.
const drain = async (turn: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> => {
    const frames: AgentEvent[] = [];
    for await (const frame of turn) {
        frames.push(frame);
        if (frame.kind === "plan") {
            setTimeout(() => cards.resolve({ kind: "plan", requestId: frame.requestId, approve: true }), 0);
        }
    }
    return frames;
};

test.each([
    ["its own message", new Error("agent binary not found"), "agent binary not found"],
    // What a spawn library that rejects with a bare exit status hands back: no Error, so no message of its own.
    ["the runtime's words where it carries none", "exit 127", "the agent failed to start"],
])("a handle that fails to open is the turn's one error, then done, with nothing served: %s", async (_what, thrown: unknown, message) => {
    const frames = await drain(
        vendorTurn(request(), {
            open: async () => {
                throw thrown;
            },
            unopened: "the agent failed to start",
            async *serve() {
                yield { kind: "delta", text: "served" };
            },
            failure: () => "unused",
        }),
    );

    expect(frames).toEqual([{ kind: "error", message }, { kind: "done" }]);
});

test("an opened handle serves the turn under a gate that lives exactly as long as the turn", async () => {
    const order: string[] = [];
    const frames = await drain(
        vendorTurn(request({ conversationId: "vendor-turn-1" }), {
            open: () => "handle",
            unopened: "unused",
            async *serve(handle) {
                order.push(`serve ${handle} tainted=${String(conversationTainted("vendor-turn-1"))}`);
                yield { kind: "delta", text: "done it" };
            },
            failure: () => "unused",
            close: (handle) => order.push(`close ${handle}`),
        }),
    );

    expect(frames).toEqual([{ kind: "delta", text: "done it" }, { kind: "done" }]);
    expect(order).toEqual(["serve handle tainted=true", "close handle"]);
    expect(conversationTainted("vendor-turn-1")).toBe(false);
});

test("a turn that throws surfaces the runtime's sentence for it, closes, and still ends in done", async () => {
    const closed: string[] = [];
    const frames = await drain(
        vendorTurn(request(), {
            open: () => ({ stderr: "segfault" }),
            unopened: "unused",
            async *serve() {
                yield { kind: "thinking", text: "starting" };
                throw new Error("connection reset");
            },
            failure: (error, handle) => `${(error as Error).message}: ${handle.stderr}`,
            close: (handle) => closed.push(handle.stderr),
        }),
    );

    expect(frames).toEqual([{ kind: "thinking", text: "starting" }, { kind: "error", message: "connection reset: segfault" }, { kind: "done" }]);
    expect(closed).toEqual(["segfault"]);
});

// A runtime that records each phase it is asked to run, planning "1. tidy" whenever it is planning.
const recorded = () => {
    const phases: { text: string; images: number; sessionId: string | undefined; planning: boolean }[] = [];
    const phase = async function* (text: string, images: readonly unknown[], sessionId: string | undefined, planning: boolean) {
        phases.push({ text, images: images.length, sessionId, planning });
        yield { kind: "delta", text: "ran" } satisfies AgentEvent;
        return { sessionId: "s-1", planText: planning ? "1. tidy" : undefined, errored: false };
    };
    return { phases, phase };
};

test("a run names every attachment it does not send natively, planning or not, and the approved plan executes on the planned session", async () => {
    const direct = recorded();
    await drain(textPlanTurn(PI, request({ attachments: ["/w/notes.md", "/w/shot.png"] }), false, direct.phase));
    expect(direct.phases).toEqual([
        { text: withFileNote("tidy the parser", ["/w/notes.md", "/w/shot.png"]), images: 0, sessionId: "s-0", planning: false },
    ]);

    const runtime = recorded();
    const frames = await drain(
        textPlanTurn(PI, request({ attachments: ["/w/notes.md", "/w/shot.png"], permissionMode: "plan" }), false, runtime.phase),
    );

    expect(runtime.phases).toEqual([
        { text: PLAN_PREAMBLE + withFileNote("tidy the parser", ["/w/notes.md", "/w/shot.png"]), images: 0, sessionId: "s-0", planning: true },
        { text: EXECUTE_PROMPT, images: 0, sessionId: "s-1", planning: false },
    ]);
    expect(frames.filter((frame) => frame.kind === "plan")).toEqual([{ kind: "plan", requestId: expect.any(String), text: "1. tidy" }]);
});
