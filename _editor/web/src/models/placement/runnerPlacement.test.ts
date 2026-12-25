// Which runner a conversation is on, and the conversation a runner view that is not any one conversation's (a desktop, a
// window nobody owns) is asked through.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import { Conversation } from "../conversations/session/conversation";
import { readStoredTabs, snapshotTab } from "../conversations/tabs/tabSnapshot";
import { restoreTab } from "../conversations/tabs/useChat-tabs";
import { registry } from "../fleet/useAgents-registry";
import { conversationOnRunner, placedRunner } from "./runnerPlacement";

afterEach(resetSandboxScope);

const rostered = (over: Partial<AgentSummary>): void => {
    registry.value = [{ id: `c1`, status: `idle`, attention: NO_ATTENTION, ...over } as AgentSummary];
};

it("asks through a conversation placed on that runner, never an archived one", () => {
    const agents = [{ id: `here` }, { id: `old`, runner: `rog`, archivedAt: 1 }, { id: `live`, runner: `rog` }, { id: `other`, runner: `z440` }];
    expect([conversationOnRunner(`rog`, agents), conversationOnRunner(`z440`, agents), conversationOnRunner(`omen`, agents)]).toEqual([`live`, `other`, undefined]);
});

it("keeps a draft's machine through a reload", () => {
    const draft = new Conversation(`c1`);
    draft.runner.value = `omen`;
    const [stored] = readStoredTabs(JSON.stringify({ tabs: [snapshotTab(draft)] }));
    expect(placedRunner(restoreTab(stored!))).toBe(`omen`);
});

it("reads a running conversation's machine off the roster, whatever this window placed", () => {
    const chat = new Conversation(`c1`);
    chat.registered.value = true;
    // Opened from the board: this window never placed it.
    rostered({ runner: `omen` });
    expect(placedRunner(chat)).toBe(`omen`);
    // Brought back to this sandbox, while the window still holds where it had put it.
    chat.runner.value = `omen`;
    rostered({});
    expect(placedRunner(chat)).toBeUndefined();
    // Running in another sandbox, whose machines are not this one's.
    rostered({ runner: `omen` });
    chat.box.value = `sb-elsewhere`;
    expect(placedRunner(chat)).toBeUndefined();
});
