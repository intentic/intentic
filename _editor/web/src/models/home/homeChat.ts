import type { HomeConversation } from "@intentic/sandbox-contract/schemas/agents-list";
import { shallowRef } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { queryClient } from "../../lib/queryPersistence";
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

const keyOf = (sandboxId: string, conversationId: string): string => `${sandboxId}:${conversationId}`;

const keptHome = (sandboxId: string, conversationId: string): Conversation | undefined =>
    useChat().conversations.value.find((conversation) => conversation.conversationId === conversationId) ?? held.get(keyOf(sandboxId, conversationId));

/** The live conversation for a sandbox's home, opened (an existing one replayed from its card) on first ask. */
export const homeConversationFor = (sandboxId: string, home: HomeConversation, title: string): Conversation => {
    const kept = keptHome(sandboxId, home.conversationId);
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
    held.set(keyOf(sandboxId, home.conversationId), conversation);
    return conversation;
};

/** Which conversation is the reader's home in a sandbox (the open one, unless named): read ahead of the page that shows it. */
export const homeQuery = (at?: string) => rpcQuery(`agents.home`, undefined, { at, background: true, unpersisted: true });

/** Asks a sandbox which conversation is the reader's home, whatever it answered before. */
export const askHome = (sandboxId: string): Promise<HomeConversation> => {
    const { queryKey, queryFn } = homeQuery(sandboxId);
    return queryClient.fetchQuery({ queryKey: queryKey.value, queryFn, staleTime: 0, retry: false });
};

/**
 * A sandbox's home as an earlier answer has it, for the frame the page opens in: until it was asked for, every visit stood
 * an empty page between two that share a picture (2026-12-31). None when that answer is from before the home was started and
 * its card is on the board by now, since only a new one brings the card it is replayed from.
 */
export const knownHome = (sandboxId: string, title: string): Conversation | undefined => {
    const home = queryClient.getQueryData<HomeConversation>(homeQuery(sandboxId).queryKey.value);
    if (home === undefined) {
        return undefined;
    }
    const startedSince = home.agent === undefined && agentById(home.conversationId) !== undefined;
    return startedSince ? keptHome(sandboxId, home.conversationId) : homeConversationFor(sandboxId, home, title);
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
