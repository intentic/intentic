import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { builtInAsk, cursorOwner } from "./cursor-approvals.js";

// Which calls of a Cursor turn are put to a person, and when; what the card itself does is the person seam's
// (agent/person/person.test.ts).

const cards = parkedCards(memoryFleet().conversations);
const EDIT = { toolName: "Write", displayName: "Edit file", title: "Edit this file?", path: "src/a.ts" };

const ownerIn = (permissionMode: "default" | "bypassPermissions", asking: boolean) => {
    const pushed: AgentEvent[] = [];
    const { signal } = new AbortController();
    const request = { spec: { prompt: "", cwd: WORKSPACE_ROOT, conversationId: "c-1" }, policy: { permissionMode }, hooks: { cards }, signal };
    return { pushed, owner: cursorOwner(request, (event) => pushed.push(event), signal, () => asking) };
};

test("every mode but default runs every call without asking", () => {
    expect(ownerIn("bypassPermissions", true).owner).toBeUndefined();
});

test("a default-mode call waits on the card, which says why it is up", async () => {
    const { pushed, owner } = ownerIn("default", true);
    const answer = owner?.approve(EDIT);
    const card = pushed[0];
    expect(card).toMatchObject({ kind: "permission", toolName: "Write", reason: "You asked to approve each call in this conversation." });
    cards.resolve({ kind: "permission", requestId: card?.kind === "permission" ? card.requestId : "", decision: "once" });
    expect(await answer).toMatchObject({ allow: true });
});

test("the planning phase asks nobody", async () => {
    const { pushed, owner } = ownerIn("default", false);
    expect(await owner?.approve(EDIT)).toMatchObject({ allow: true });
    expect(pushed).toEqual([]);
});

test("a read is no card's business; a write, a deletion and a command are", () => {
    expect(builtInAsk("Read", { file_path: "/x" })).toBeUndefined();
    expect(builtInAsk("Grep", {})).toBeUndefined();
    expect(builtInAsk("Delete", { file_path: "/x" })).toMatchObject({ toolName: "Delete", path: "/x" });
    expect(builtInAsk("Shell", { command: "ls" })).toMatchObject({ program: { text: "ls", language: "bash" } });
});
