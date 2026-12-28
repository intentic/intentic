import type { Need, NeedAnswer, NeedAsk, NeedKind, NeedSecretInputSchema, NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import type { z } from "zod";
import type { TurnStanding } from "../conversations/actor/turn-standing.js";

// What each kind of need knows how to do (kinds/*.ts), so needs.ts stays one lifecycle for all of them: turn an
// agent's ask into the daemon's own subject, tell when a need is met, carry out a person's answer.

// The raising turn, as far as an ask is answered by it.
export interface AskContext {
    readonly conversationId: string;
    // Undefined when the conversation has no turn this daemon planned (a shell outside any turn).
    readonly standing: TurnStanding | undefined;
}

// What an ask comes to. `met`: nothing to raise, it is usable already, and `message` says how. `refused`: nothing
// raised, and `message` says why and what to do instead. `raise`: the daemon's subject and title for a new need.
export type Resolved =
    | { readonly kind: "met"; readonly message: string }
    | { readonly kind: "refused"; readonly code: string; readonly message: string }
    | { readonly kind: "raise"; readonly subject: NeedSubject; readonly title: string };

// "Where it's kept" on a secret need's card (NeedSecretInputSchema `keepOn`): which computer's keyring keeps the
// value, and how that keyring answers this sandbox for it.
export type SecretKeepOn = NonNullable<z.infer<typeof NeedSecretInputSchema>["keepOn"]>;

// What a person gave on a secret's card beside its value: a computer's keyring to keep it in instead, and the hosts it
// may go to unasked, of those the agent proposed (kinds/secret-need.ts).
export interface SecretGiven {
    readonly keepOn?: SecretKeepOn | undefined;
    readonly hosts?: readonly string[] | undefined;
}

// A need met: the daemon's sentence on how, and what the agent can do with it now and next turn. `subject` is the need's
// subject as the answer left it, where the answer carried something the subject keeps (a queued payment's approval).
export interface Met {
    readonly result: string;
    readonly use: readonly string[];
    readonly subject?: NeedSubject;
}

// A need whose subject was answered elsewhere: what the conversation is told when it is declined for it. `withdrawn`: nobody
// answered it and nobody waits for it any more, so it is taken back with that sentence, and nobody is told.
export interface Gone {
    readonly gone: string;
    readonly withdrawn?: true;
}

export const isGone = (checked: Met | Gone | undefined): checked is Gone => checked !== undefined && "gone" in checked;

// Who answered, as the request verified them.
export interface Answerer {
    readonly email: string | undefined;
    // The agent itself (`needs done`): it already knows, so it is never told, and the record says whose word it was.
    readonly agent?: true;
    // (2026-11-22) The request's own bearer clears the maintainer floor, checked the way the doors that act on a connected
    // device check it (owner-gates.ts `requireMaintainer`): the owner, or someone with Full access, signed in. The answer
    // route's floor already keeps every member below that out, but a machine credential the route's grants admit (an
    // operator panel's token, an extension's) arrives there with nobody behind it. A kind whose yes changes one of the
    // owner's computers (host-power) asks for this instead. Absent: not vouched for, which such a kind reads as no.
    readonly maintainer?: true;
    // The request's own bearer holds the Secrets right (owner-gates.ts `ensureRight`), asked for the kind that right decides
    // (a stack's secrets, kinds/deploy-need.ts). Absent: not vouched for, as above.
    readonly keepsSecrets?: true;
    // (2026-12-02) The owner's guardrails, answering yes without a card where `capabilities.proposals` or `sandbox.manage`
    // allows it (needs.ts `approveUnasked`): no person, so no email, and the record says whose yes it was (`byGuardrails`).
    readonly guardrails?: true;
    // (2026-12-21) The conversation's standing yes, given on another of its cards or put on from its own: it answers an ask
    // still open that it reaches (queued/queued-need.ts `restand`). `email` is who gave it, where anyone is known.
    readonly standing?: true;
    // (2026-12-21) A reply to the card an ask is drawn as (POST /agent/reply), whose own rule says who may answer it.
    readonly card?: true;
    // (2026-12-26) An organisation's admin, on its page and not in this sandbox (org-asks.ts): nobody here saw the answer
    // given, so a no wakes the conversation as a yes does.
    readonly fromOrg?: true;
}

// What a person's answer did. `met` and `declined` settle the need; `working` is a yes still being carried out (a
// connection's form open, an overlay approved but not built); `refused` leaves it waiting, with the reason.
export type Answered =
    | ({ readonly status: "met" } & Met)
    | {
          readonly status: "working";
          readonly subject?: NeedSubject;
          // What the agent is told while the yes is still being carried out, where it asked in the same call (a yes the
          // guardrails gave): what happens next, and that the answer reaches it by itself.
          readonly note?: string;
      }
    | { readonly status: "declined"; readonly result: string }
    | { readonly refused: string };

export interface NeedKindHandler {
    readonly resolve: (ask: NeedAsk, context: AskContext) => Promise<Resolved>;
    // Whether the need is met now, looked up fresh. Undefined means not yet; `gone` means it never will be, because what it
    // asked for was turned down or taken away somewhere other than its own card (the need is declined with that sentence,
    // rather than left offering an answer nothing can act on any more).
    readonly check: (need: Need) => Promise<Met | Gone | undefined>;
    // A person's answer other than a decline, which needs.ts handles for every kind alike.
    readonly answer: (need: Need, answer: Exclude<NeedAnswer, { kind: "decline" }>, by: Answerer) => Promise<Answered>;
    // Who may answer at all, yes or no, when the kind names them (a release's approvers): the reason a click from
    // anybody else is refused, leaving the need waiting for somebody who can. Absent: anyone who reaches the route.
    readonly mayAnswer?: (need: Need, by: Answerer) => string | undefined | Promise<string | undefined>;
    // Whether the agent's own word may close an open need as met (`needs done`): only where nothing `check` reads can
    // ever see it met, so a person's "it is fixed" said in the chat, and a retry that worked, are all there is. Absent:
    // never, since the daemon closes the need itself the moment it is met.
    readonly agentMayClose?: (need: Need) => boolean;
    // (2026-12-28) Whether a yes gives the agent nothing more and undoes nothing for good, so the owner's guardrails may give
    // it under `sandbox.manage` (unasked.ts). Where it is true, `answer` carries out an approve from the guardrails itself,
    // which for some kinds a person's own editor does before it answers. Absent: never.
    readonly routine?: (need: Need) => Promise<boolean>;
    // Before a need the daemon raises itself is stored or drawn; a rejection raises nothing.
    readonly raised?: (need: Need) => Promise<void>;
    // What a decline undoes, where the kind left something behind (a drafted overlay step).
    readonly declined?: (need: Need) => Promise<void>;
    // The same for one that ended with nobody's answer.
    readonly withdrawn?: (need: Need) => Promise<void>;
    // Whether a met need only reaches the agent on its conversation's next turn: a grant, a release, an account a turn
    // mounts at its start. Such a need continues the conversation once its current turn ends.
    readonly nextTurn: (need: Need) => boolean;
    // Two asks are the same need when this key matches, so asking twice finds the first rather than raising again.
    readonly key: (subject: NeedSubject) => string;
    // (2026-11-22) False for a need the daemon raises for a person about a conversation, never for its agent: a host-power
    // card, raised when work booked for later would be slept through. However it ends, nothing is steered into a running
    // turn and no turn is woken to hear it, at the answer, at the end of a turn or at boot: a woken turn spends an
    // allowance, and here it would also run the booked work hours early, the very thing the card is about. The agent
    // never deals with it either: `needs` leaves it out, and `needs cancel` and `needs done` refuse it, since it was
    // never the agent's to ask or to take back. Its card, its push and the board's badge are as any need's. Absent: the
    // agent is told, as it is of every need it asked.
    readonly tellsAgent?: false;
    // (2026-11-25) The outcome that sets the conversation going again when no call is holding for it, where it is not a
    // met need's: `declined` wakes it for a no (steered into a live turn, else a turn of its own) and tells it nothing of a
    // yes. A redirect is this way round: sent on to another sandbox, nothing is left to do here and a woken turn would
    // spend an allowance to say so; kept here, the person is asking the agent to get on with it. Absent: a yes wakes it, a
    // no reaches only a live turn.
    readonly wakesOn?: "declined";
    // (2026-12-02) What the conversation is told of the need's end, in the kind's own words, in place of the general
    // wake (contract events/need-wake.ts); undefined for an end it tells nobody of. Told whatever `continueWhenNeedMet`
    // says: a yes to a call a gate asked about (queued/queued-need.ts) is the owner's word to make the call again, which a conversation
    // left asleep would never hear, and a no with a note wakes it too. A bare no still reaches a live turn alone.
    readonly wakeWith?: (need: Need) => string | undefined;
}

// Whether the conversation's agent hears of this need at all (`tellsAgent`). Pure.
export const agentHears = (kinds: NeedKinds, need: Pick<Need, "subject">): boolean => kinds[need.subject.kind].tellsAgent !== false;

export type NeedKinds = Readonly<Record<NeedKind, NeedKindHandler>>;
