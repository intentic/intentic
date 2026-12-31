import { AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX, PANEL_SESSION_PREFIX, WEB_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import type { Logger } from "pino";
import type { ActivityStore } from "../../../activity/activity-store.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { publishRuntimeChange } from "../../../seams/runtime-feed.js";
import { panesChanged } from "../../../terminal/pane-listing.js";
import type { LostSession } from "../../../terminal/servers/server-keeper.js";
import type { TmuxServer } from "../../../terminal/servers/tmux-servers.js";
import { steerTurn } from "../../checkpoints/agent-steering.js";

/* A TERMINAL SERVER THAT DIED, TOLD TO WHOEVER HAD SOMETHING RUNNING ON IT (2026-12-31). terminal/servers/server-keeper.ts
   starts it again and hands over the sessions that went. An agent hears it in its live turn, since the command it waits on
   ended without a word of why; Activity keeps it for the owner, one entry per conversation, and one naming the owner's own
   terminals. A session whose commands had all finished lost nothing but its output, and is only in the log. */

export interface LostTerminalsDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "steer">;
    readonly activity: Pick<ActivityStore, "append">;
    readonly logger: Pick<Logger, "warn">;
}

const KINDS = [
    [WEB_SESSION_PREFIX, "terminal"],
    [PANEL_SESSION_PREFIX, "dev server"],
    [JOB_SESSION_PREFIX, "job"],
] as const;

const named = ({ name }: LostSession): string => {
    const kind = KINDS.find(([prefix]) => name.startsWith(prefix));
    return kind === undefined ? `terminal ${name}` : `${kind[1]} ${name.slice(kind[0].length)}`;
};

const listed = (names: readonly string[]): string =>
    names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

/** What the owner reads of the sessions nobody's conversation started. Pure. */
const ownTerminalsLost = (sessions: readonly LostSession[]): string =>
    `The terminal server stopped, and what ran on it ended with it: ${listed(sessions.map(named))}. The server has been started again.`;

/** What a conversation hears of its own. Pure. */
const agentTerminalsLost = (sessions: readonly LostSession[]): string => {
    const byHand = sessions.filter(({ name }) => !name.startsWith(AGENT_SESSION_PREFIX)).map(({ name }) => name);
    return (
        "The terminal server this conversation's commands run on stopped, and every command still running on it ended with it" +
        `${byHand.length === 0 ? "" : `, tmux session${byHand.length === 1 ? "" : "s"} ${listed(byHand)} included`}. ` +
        "The server has been started again; what had not finished has to be run again."
    );
};

/** Tells each conversation, and the owner, which of their sessions went. Never throws. */
export const tellLostTerminals = (deps: LostTerminalsDeps, server: TmuxServer, sessions: readonly LostSession[]): void => {
    panesChanged();
    publishRuntimeChange("terminals");
    const running = sessions.filter((session) => session.running);
    const byOwner = Map.groupBy(running, ({ owner }) => owner);
    for (const [conversationId, theirs] of byOwner) {
        const said = conversationId === undefined ? ownTerminalsLost(theirs) : agentTerminalsLost(theirs);
        if (conversationId !== undefined) {
            // Into the live turn, between two tool calls, as the sandbox's words: a turn at rest is never started for it.
            steerTurn(deps.conversations, conversationId, { text: said, voice: "sandbox" });
        }
        void deps.activity
            .append({
                direction: "system",
                type: "terminals.lost",
                ...(conversationId === undefined ? {} : { conversationId }),
                content: said,
                extra: { server, sessions: theirs.map(({ name }) => name) },
            })
            .catch((error: unknown) =>
                deps.logger.warn({ err: error }, "terminals: the ones lost with their server could not be written to Activity"),
            );
    }
};
