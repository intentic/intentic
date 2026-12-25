import { ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { provenTurnOrRefuse } from "../../auth/scope/proven-turn.js";
import { type AskDeps, askPerson } from "../../guard/ask-person.js";
import { opt } from "../../opt.js";

// Asking the owner to loosen a guard of a secret's own (its hosts, the programs it is typed into): the one change to a
// guard the agent cannot make alone. A guard the owner set is only the owner's to loosen (guard/answerers.ts), so no
// standing yes answers it.

export type WidenVerdict = { readonly approvedBy?: string } | { readonly refusal: string };

/**
 * A loosening from somebody who does not run secrets: the agent's CLI asks the owner on a card, through `widen`, and
 * waits; anybody else hears `notTheirs`. Answers who approved it.
 */
export const approveLoosening = async (
    context: OrpcContext,
    request: { readonly conversationId: string | undefined; readonly signal: AbortSignal | undefined; readonly notTheirs: string },
    widen: (asked: { readonly conversationId: string | undefined; readonly signal: AbortSignal }) => Promise<WidenVerdict>,
): Promise<string | undefined> => {
    if (context.headers.get("x-intentic-agent") === null) {
        throw new ORPCError("FORBIDDEN", { message: request.notTheirs });
    }
    const verdict = await widen({
        // The card goes to the turn that proves it asks; a name without its proof is refused, never carded.
        conversationId: provenTurnOrRefuse(context.headers, request.conversationId),
        signal: request.signal ?? new AbortController().signal,
    });
    if ("refusal" in verdict) {
        throw new ORPCError("FORBIDDEN", { message: verdict.refusal });
    }
    return verdict.approvedBy;
};

interface GuardChange {
    readonly gate: "host-guard" | "program-guard";
    // The tool its card names, which also says whose answer it takes.
    readonly toolName: "secrets.hosts" | "secrets.programs";
    readonly subject: string;
    // The guard asked for: a yes is kept for exactly this one.
    readonly to: unknown;
    readonly title: string;
    // The guard as it stands, for the card's explanation.
    readonly standing: string;
    // What the owner could add on the Secrets view instead: "host", "program".
    readonly entry: string;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export const askToLoosen = async (deps: AskDeps, change: GuardChange): Promise<WidenVerdict> => {
    const guard = `${change.entry} guard`;
    const asked = await askPerson(deps, {
        gate: change.gate,
        conversationId: change.conversationId,
        key: `${change.subject}\u0000${JSON.stringify(change.to)}`,
        words: {
            doing: `loosening ${change.subject}'s ${guard}`,
            notYet: "Nothing has changed yet",
            again: `Make the same request again now, with the same ${change.entry}s.`,
            declinedSo: "the guard is unchanged",
        },
        standing: "none",
        wait: { signal: change.signal },
        judge: () => ({
            card: {
                kind: "permission",
                toolName: change.toolName,
                title: change.title,
                displayName: `Loosen ${guard}`,
                explain: change.standing,
                reason: `only the owner can loosen a secret's ${guard}`,
            },
        }),
    });
    if (asked.yes) {
        return { ...opt("approvedBy", asked.approvedBy) };
    }
    // Nobody to answer: what they could do without this card.
    const alone = asked.why === "nowhere" || asked.why === "unanswered" ? ` The owner can add a ${change.entry} on the Secrets view.` : "";
    return { refusal: `${asked.text}${alone}` };
};
