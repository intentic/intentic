import { canonicalJson } from "@intentic/sandbox-contract/s2s";
import type { ShareLinkAccessInput, ShareLinkExpiry, ShareLinkKeeper, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import type { Services } from "../composition.js";
import type { OutwardAsk } from "../guard/outbound-guard.js";
import { opt } from "../opt.js";
import { CONVERSATION_HEADER, provesOwner, TURN_PROOF_HEADER } from "../seams/workload-stamp.js";

// AN AGENT'S LINK IS AN OUTWARD ACTION. Making one, or taking one's copy again, publishes what it carries to whoever holds
// the link, so a call made by anything but a signed-in person (the agent's `share-links` command, a panel process, a
// program's token) goes through the outward gate first, as an agent's message does (s2s/messages/send-guard.ts): the
// owner's guardrail for `outward.actions`, item `share-links.link.create` or `share-links.link.update` (or
// `share-links.*`), no looser than `outside.risky` in a turn that took in outside content (guard/outbound-guard.ts).
// Under Comfort it goes ahead and is recorded in Activity; queued, the owner's yes wakes the conversation to make the
// same call again; asked, a card. A person's own press in the editor is theirs, and is neither gated nor recorded here.

const PROVIDER = "share-links";

export type LinkAct = "link.create" | "link.update";

export interface LinkCall {
    readonly title: string;
    readonly source: ShareLinkSource;
    // Who may open it, as asked for; never a password into a key or a card.
    readonly access?: ShareLinkAccessInput["kind"] | undefined;
    readonly invitees?: readonly string[] | undefined;
    readonly expiry?: ShareLinkExpiry | undefined;
    readonly notify?: boolean | undefined;
    readonly keptBy?: ShareLinkKeeper | undefined;
    // The link being taken again, for an update.
    readonly id?: string | undefined;
}

// The conversation an agent's command names, believed only with its turn's proof.
const provenConversation = (headers: Headers): string | undefined => {
    const named = headers.get(CONVERSATION_HEADER) ?? undefined;
    return named !== undefined && named !== "" && provesOwner(named, headers.get(TURN_PROOF_HEADER) ?? undefined) ? named : undefined;
};

const sourceWords = (source: ShareLinkSource): string =>
    source.kind === "conversation" ? `the conversation ${source.conversationId}` : `the ${source.kind} ${source.path}`;

const accessWords = (call: LinkCall): string => {
    if (call.access === "password") {
        return "anyone with the link and its password";
    }
    if (call.access === "invite") {
        return `${(call.invitees ?? []).join(", ")}, signing in`;
    }
    return "anyone with the link";
};

/** What the gate is asked about one link: the question names what is shared and who may open it; the key its yes is kept under is the whole call. Pure. */
const linkAsk = (act: LinkAct, conversationId: string | undefined, call: LinkCall): OutwardAsk => {
    const key = canonicalJson({
        act,
        id: call.id ?? null,
        title: call.title,
        source: call.source,
        access: call.access ?? null,
        invitees: call.invitees === undefined ? null : [...call.invitees],
        expiry: call.expiry ?? null,
        notify: call.notify ?? false,
        ...opt("keptBy", call.keptBy),
    });
    const what = sourceWords(call.source);
    const shown =
        act === "link.create"
            ? [`Share ${what} as a link titled "${call.title}"`, `Opens for: ${accessWords(call)}`, `Expires: ${call.expiry ?? "30d"}`,
                ...(call.notify ? ["Email the owner when opened. This sends the title to the platform."] : [])].join("\n")
            : `Take the copy behind the link "${call.title}" again from ${what}, so it shows what is there now`;
    return {
        provider: PROVIDER,
        type: act,
        conversationId,
        call: key,
        whole: async () => ({ key, shown }),
        title: act === "link.create" ? `Let the agent share ${what} as a link?` : `Let the agent update the shared link "${call.title}"?`,
    };
};

export type LinkGateDeps = Pick<Services, "outwardGate" | "activity" | "logger">;

/** The owner's guardrail on a link a program asks for: the refusal (never, queued, a declined card), else undefined; recorded in Activity either way. */
export const linkRefusal = async (deps: LinkGateDeps, headers: Headers, act: LinkAct, call: LinkCall): Promise<string | undefined> => {
    const conversationId = provenConversation(headers);
    const answer = await deps.outwardGate.check(linkAsk(act, conversationId, call));
    const refused = answer.allow ? undefined : answer.reason;
    void deps.activity
        .append({
            provider: PROVIDER,
            direction: "out",
            type: act,
            content: call.title,
            ...opt("conversationId", conversationId),
            ...opt("outcome", refused === undefined ? undefined : ("error" as const)),
            ...opt("error", refused),
        })
        .catch((error: Error) => deps.logger.warn({ err: error }, "activity append failed"));
    return refused;
};
