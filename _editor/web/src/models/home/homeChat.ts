import type { HomeConversation } from "@intentic/sandbox-contract/schemas/agents-list";
import { shallowRef } from "vue";
import type { HomeTalk } from "../../lib/routes/homeTalk";
import { agentById, type FleetAgent } from "../fleet/useAgents-fleet";
import { agentSeed } from "../fleet/useAgents-actions";
import { agentTabOf } from "../conversations/panel/useChat-reveal";
import { hydrateOnce } from "../conversations/run/useChat-sessions";
import { Conversation } from "../conversations/session/conversation";
import { restoreTab } from "../conversations/tabs/useChat-tabs";
import { useChat } from "../conversations/run/useChat";
import { otherFleet } from "../fleet/fleetScope";
import { readFleetAt } from "../sandbox/live/fleetAcross";

// THE MASTER VIEW'S ONE CHAT: the person's home conversation in the active sandbox, which its room is a face of
// (features/home/room/HomeRoom.vue), and the conversations doing what it set going, each read whole in the room's place
// (lib/routes/homeTalk.ts). Built for the master view rather than seated among the shell's chat tabs, so
// neither the tabs a sandbox switch restores, nor a chat popped out into its own window, decides what it shows, and
// opening the master view moves nothing in the shell's own chat. A tab of it already open is the same conversation, and
// is reused rather than twinned.

// the person's home conversation in the active sandbox, while the master view is on screen; one per window
export const homeConversation = shallowRef<Conversation | undefined>();

// The conversation the master view shows whole, in place of its room (lib/routes/homeTalk.ts): what the panel lent its page
// draws; one per window.
export const homeTalking = shallowRef<Conversation | undefined>();

// The sandbox whose home conversation the master view has on screen, ready for a message: what a sandbox made on Home
// waits on for its first start, where no workspace is drawn for its gate to pass (AddSandboxOpening.vue).
// one master view per window
export const homeShownFor = shallowRef<string | undefined>();

// Each sandbox's home kept for this page load, so coming back to a sandbox finds its home as it was left.
const held = new Map<string, Conversation>();

/** The live conversation for a sandbox's home, opened (an existing one replayed from its card) on first ask. */
export const homeConversationFor = (sandboxId: string, home: HomeConversation, title: string): Conversation => {
    const open = useChat().conversations.value.find((conversation) => conversation.conversationId === home.conversationId);
    if (open !== undefined) {
        return open;
    }
    const key = `${sandboxId}:${home.conversationId}`;
    const kept = held.get(key);
    if (kept !== undefined) {
        return kept;
    }
    const conversation = home.agent === undefined ? new Conversation(home.conversationId) : restoreTab({ ...agentTabOf(home.agent), isolated: true });
    if (home.agent !== undefined) {
        hydrateOnce(conversation);
    }
    // Its first turn opens it in a copy of its own (the daemon refuses a home on the shared tree), named as the home.
    conversation.isolated.value = true;
    conversation.title.value ??= title;
    held.set(key, conversation);
    return conversation;
};

// The conversations Home has shown at work, each kept for this page load, so going back to one finds it as it was left.
const atWork = new Map<string, Conversation>();

// The card of a conversation at work, which says the model and account it goes on with: this sandbox's own, or the other
// one's, asked now if it has not been. Undefined where that sandbox does not answer.
const cardAt = async (conversationId: string, at: string | undefined): Promise<FleetAgent | undefined> => {
    if (at === undefined) {
        return agentById(conversationId);
    }
    const there = (): FleetAgent | undefined => otherFleet.value.find((agent) => agent.id === conversationId && agent.sandboxId === at);
    const known = there();
    if (known !== undefined) {
        return known;
    }
    await readFleetAt(at);
    return there();
};

/** The live conversation doing a piece of work, in this sandbox or the one named, read from where it runs. */
export const workConversationFor = async (
    sandboxId: string,
    { conversationId, sandboxId: at }: HomeTalk & { readonly conversationId: string },
): Promise<Conversation> => {
    const key = `${at ?? sandboxId}:${conversationId}`;
    const known = (): Conversation | undefined =>
        (at === undefined ? useChat().conversations.value.find((conversation) => conversation.conversationId === conversationId) : undefined) ?? atWork.get(key);
    if (known() === undefined) {
        const card = await cardAt(conversationId, at);
        if (known() === undefined) {
            const tab = card === undefined ? { conversationId, isolated: true, registered: true, ...(at === undefined ? {} : { box: at }) } : agentTabOf(agentSeed(card));
            const conversation = restoreTab(tab);
            hydrateOnce(conversation);
            atWork.set(key, conversation);
        }
    }
    return known()!;
};
