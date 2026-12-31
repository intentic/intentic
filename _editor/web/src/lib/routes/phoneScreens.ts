import { here, linkOf, page, type RouteRead } from "./links";

// The phone's screen geometry as pure rules, importable by the router and the shell without the composables' graph.
// Each address is the frame and sandbox the reader is in (links.ts `here`), unless a route is named for it.

/** The phone's chat surface for a conversation: the agent's page, since a conversation is its own screen there. */
export const mobileChatPath = (conversationId: string, route?: RouteRead): string => here(page.agent(conversationId), route);

/** The query key naming which of an agent's two phone pages its route opens on, and the values it reads: its changes, or
 *  in the Android app the chat as this page draws it, for what the app's own conversation cannot (`WHOLE_VIEW`). */
export const AGENT_VIEW = `view`;
export const CHANGES_VIEW = `changes`;
export const WHOLE_VIEW = `whole`;

/** One page an agent showed in its conversation, full screen (ChatPageScreen), by the page's own id. */
export const agentPagePath = (conversationId: string, pageId: string): string => here(page.agentPage(conversationId, pageId));

/** The board, or a conversation under it: home needs no way back, and a conversation's screen draws its own arrow to
 *  the board. Every other screen a phone opens gets the shell's. Either form of address. */
export const ownsWayBack = (path: string): boolean => {
    const shown = linkOf(path)?.page;
    return shown === `agents` || shown === `agent` || shown === `agentPage`;
};
