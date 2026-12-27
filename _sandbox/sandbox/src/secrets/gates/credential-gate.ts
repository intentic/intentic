import type { CredentialGateKind, CredentialLane } from "@intentic/sandbox-contract/schemas/secrets";
import type { CredentialOffer } from "@intentic/sandbox-contract/events/requests";
import { nameApprovers } from "../../guard/answerers.js";
import { type AskDeps, askPerson, type Question, type Verdict, verdictOf } from "../../guard/ask-person.js";
import { whyOf } from "../../guard/card-offers.js";
import type { CredentialGatesStore } from "../credential-gates.js";
import type { Grants } from "../../grants/grants.js";
import { type ConversationReachOf, outOfReachReason, reachAllows } from "../credential-reach.js";
import { oneLine } from "@intentic/base/one-line";
import { opt } from "../../opt.js";

// The single choke point every credential-spending exit routes through, so the rule and its refusal wording exist once.
// Addressed to a named, verified approver list, not the owner, and fails closed rather than holds when nobody can be
// asked. Not a lock on the vault: a wall on when an agent's own judgment may decide to spend. Its card waits for an
// approver however long that takes, whoever started the turn (guard/ask-person.ts): a caller that stops waiting leaves it
// up, and a release given after that wakes the conversation to make the same call again.

// Max length of the card's location line: enough to recognize a command or host, short enough to stay a card.
const DETAIL_MAX = 80;

export interface CredentialGateDeps extends AskDeps {
    readonly gates: CredentialGatesStore;
    readonly grants: Pick<Grants, "ready" | "held">;
    // What the conversation may spend as the people it works for may; absent, nobody is limited (a suite's gate).
    readonly reach?: ConversationReachOf;
}

export interface CredentialCheck {
    // An env/generated key or capability id; derived from a registry name by `gateTargetOf` (credential-gates.ts).
    readonly subject: string;
    readonly kind: CredentialGateKind;
    readonly lane: CredentialLane;
    // Where it would go, in reader's terms; reference-form on secret lanes since the value is not substituted yet.
    readonly detail?: string;
    // The agent's own line of rationale, where a door collects one (`secrets request --why`).
    readonly why?: string;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export type CredentialVerdict = Verdict;

export interface CredentialGate {
    readonly check: (input: CredentialCheck) => Promise<CredentialVerdict>;
}

const clipped = (text: string | undefined): string | undefined => {
    if (text === undefined || text === "") {
        return undefined;
    }
    const flat = oneLine(text, DETAIL_MAX);
    return flat === "" ? undefined : flat;
};

type Gate = Awaited<ReturnType<CredentialGatesStore["list"]>>[number];

// The release, as its named approvers read it. A yes to one scoped to the conversation is held for it
// (conversations/asks/ask-calls.ts).
const releaseOf = (gate: Gate, input: CredentialCheck): Question => {
    const detail = clipped(input.detail);
    const offer: CredentialOffer = {
        subject: gate.subject,
        kind: gate.kind,
        lane: input.lane,
        ...opt("detail", detail),
        ...whyOf(input.why),
        approvers: gate.approvers,
        scope: gate.scope,
    };
    return { card: { kind: "credential_offer", offer } };
};

export const createCredentialGate = (deps: CredentialGateDeps): CredentialGate => ({
    check: async (input) => {
        // A person's reach first, and final: it is the owner's decision about who may use what, made ahead of any
        // turn, so no approver's card answers it and nothing here is raised to ask.
        if (deps.reach !== undefined) {
            const reach = await deps.reach(input.conversationId);
            if (reach.kind === "some" && !reachAllows(reach, input.kind, input.subject)) {
                return { allow: false, reason: outOfReachReason(reach, input.subject) };
            }
        }
        // The store throws for a policy that exists but cannot be read rather than answering "nothing is gated"; this
        // catch keeps a corrupt policy file closed instead of open.
        let gate: Gate | undefined;
        try {
            const gates = await deps.gates.list();
            gate = gates.find((entry) => entry.kind === input.kind && entry.subject === input.subject);
        } catch {
            return {
                allow: false,
                reason:
                    `"${input.subject}" could not be used: the owner's credential approval policy could not be read, so it was refused rather than released on a guess.`,
            };
        }
        if (gate === undefined) {
            return { allow: true };
        }
        // A release this conversation already holds; only a conversation-scoped gate ever records one. Read once the
        // stored releases are in, so a yes from before a restart is honoured rather than asked again.
        await deps.grants.ready;
        const held = input.conversationId === undefined ? undefined : deps.grants.held({ kind: "release", conversationId: input.conversationId, what: gate.subject });
        if (held !== undefined) {
            return { allow: true, approvedBy: held.by };
        }
        const { approvers, kind, subject } = gate;
        const release = releaseOf(gate, input);
        return verdictOf(
            await askPerson(deps, {
                gate: "credential",
                conversationId: input.conversationId,
                key: `${kind}\u0000${subject}\u0000${input.lane}\u0000${input.detail ?? ""}`,
                words: {
                    who: nameApprovers(approvers),
                    doing: `releasing "${subject}"`,
                    // Where the card says the credential would go, quoted in a wake when there is anything to quote.
                    ...opt("call", clipped(input.detail)),
                    notYet: "It has not been used yet",
                    again: "Make exactly the same call again now.",
                    declinedSo: "it was not used",
                },
                standing: "none",
                wait: { signal: input.signal },
                judge: () => release,
            }),
        );
    },
});
