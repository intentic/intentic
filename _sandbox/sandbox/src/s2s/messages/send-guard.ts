import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import type { S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";

// AN AGENT'S SEND IS AN OUTWARD ACTION (docs/architecture/messages.md, "Sending"): the outward gate decides it as it
// decides a channel message, under the owner's guardrail for `outward.actions` (item `messages.message.send`, or
// `messages.*`; guard/outbound-guard.ts), and it leaves the same Activity row a channel message does. A person's own send
// from the editor is theirs, and is neither gated nor recorded.

// The action's key in the owner's rules: `<provider>.<type>`.
export const S2S_SEND_ACTION = { provider: "messages", type: "message.send" } as const;

export interface SendGuard {
    // The owner's guardrail on an agent's send from one conversation to one contact: the refusal (never, queued, a
    // declined card, the approvals queue where no card can go up), else undefined.
    readonly refusal: (conversationId: string, contact: string, text: string) => Promise<string | undefined>;
    // The Activity row for an agent's send, refused or queued.
    readonly record: (asker: Extract<S2sAsker, { kind: "turn" }>, row: ContactRow, text: string, refused: string | undefined) => void;
}

export const sendGuardOf = (services: Pick<Services, "outwardGate" | "activity" | "logger">): SendGuard => ({
    refusal: async (conversationId, contact, text) => {
        const answer = await services.outwardGate.check({ ...S2S_SEND_ACTION, conversationId, call: `${contact}\u0000${text}` });
        return answer.allow ? undefined : answer.reason;
    },
    record: (asker, row, text, refused) => {
        void services.activity
            .append({
                provider: S2S_SEND_ACTION.provider,
                direction: "out",
                type: S2S_SEND_ACTION.type,
                channelId: row.address,
                content: text,
                conversationId: asker.conversationId,
                ...opt("outcome", refused === undefined ? undefined : ("error" as const)),
                ...opt("error", refused),
            })
            .catch((error: Error) => services.logger.warn({ err: error }, "activity append failed"));
    },
});
