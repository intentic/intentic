import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AccessEnded } from "@intentic/sandbox-contract/schemas/members";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { TurnErrand, TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";

// What a turn and the fleet announce, delivered in-process to whatever reacts to it: a publisher names only the event,
// and each reacting subsystem is subscribed in composition, so neither imports the other.

// Every event by name, with what it carries.
export interface DomainEventMap {
    // A worktree turn settled, a land reached the tree, the dependency check moved: what chores fire on.
    readonly workspace: WorkspaceEvent;
    // A detached run ended, however it ended: every run, whoever started it. Announced after the turn's close ran in its
    // order (agent/run/placement/turn-close.ts); its listeners are independent of each other:
    // none reads what another writes, and one that needs an order belongs in the close instead.
    readonly "run.settled": {
        readonly conversationId: string;
        // Which run it was: what tells the turn a message opened from the ones before and after it on the same
        // conversation (conversations/recall/fleet-message-outcome.ts).
        readonly run: string;
        // Who asked for the turn (seams/turn-starter.ts); undefined for one the daemon started itself.
        readonly actor: string | undefined;
        // The same, typed: what tells a person at the keyboard from a program holding a token they minted.
        readonly speaker: TurnSpeaker | undefined;
        // What composed words the run answered are for, when the sandbox or the app composed them rather than the speaker
        // writing them (schemas/speaker.ts); absent for the speaker's own words.
        readonly errand?: TurnErrand;
        // What people wrote to it in their own words: the message that opened it, and any said into it as it ran. Absent
        // where nobody did.
        readonly said?: string;
        // Undefined for a run that ended well or was stopped.
        readonly failure: string | undefined;
        // That failure's code, for one the table names (policy/failure-codes.ts).
        readonly code?: string;
        // What it ran on, once routed: absent for one whose provider nothing had settled.
        readonly ranOn?: { readonly provider: AgentProvider; readonly harness: AgentHarness };
        // Set when the run was stopped (a person's stop, a parent's cancel) rather than ending by itself, so a report of
        // it does not say it finished.
        readonly stopped?: true;
        // Its last top-level prose; empty when it said nothing.
        readonly closing: string;
        // Set when it ran a tool of any kind; absent for one that only answered in words, as most late reports are.
        readonly worked?: true;
        // Present when its failure booked a re-run of this same turn, which the sandbox fires by itself: `at`, in epoch
        // seconds, where the moment is known.
        readonly rerun?: { readonly at?: number | undefined };
    };
    // A detached run began through the port's `start`: a person's message, a wake, a queued message, or a re-run the
    // sandbox fired by itself. A spawned child's own turns from its parent start through `run` and are not announced.
    readonly "run.started": {
        readonly conversationId: string;
        readonly speaker: TurnSpeaker | undefined;
        // Its words, for what reads who they name (conversations/people/take-part.ts).
        readonly prompt: string;
        // Which re-run this is, when the sandbox sent the turn again by itself.
        readonly resume: ResumeReason | undefined;
        // What composed words are for, when the sandbox composed them.
        readonly errand: TurnErrand | undefined;
        // How many files went with the words (account-routing/person-opening.ts).
        readonly attachments?: number;
    };
    // A detached run began, however it was started: through the port's `start` or its `run` (a spawned child's own turns,
    // which `run.started` does not announce). Told the moment the run is held, so whatever counts live runs reads it.
    readonly "run.began": { readonly conversationId: string; readonly run: string };
    // A turn begun through the port's `start` parked on its person; may happen several times a turn. `requestId` is the
    // card it parked on, which the push announcing it reads by (push/awaiting-detail.ts).
    // `insist`: told to the owner's devices even while they are active elsewhere (guard/card-offers.ts).
    readonly "turn.awaiting": { readonly conversationId: string; readonly awaiting: ParkKind; readonly requestId: string; readonly insist?: boolean };
    // A card a conversation's run parked on settled, however: answered, a standing yes, an abort. The run unparks without
    // a stored move, which whatever reads its parking hears here (links/link-tasks.ts noteLinkCardSettled).
    readonly "card.settled": { readonly conversationId: string; readonly requestId: string };
    // A need stopped waiting, however: met, declined, withdrawn. A gate's is announced as `card.settled` too.
    readonly "need.settled": { readonly conversationId: string; readonly need: string };
    // What a person's browser held here was revoked because their grant changed or went (auth/members/revoke-held.ts);
    // the wake secret a contact of a person now off the roster was handed is replaced on it (s2s/s2s-slice.ts), the computers
    // they paired are taken back (hosts/enrollment/take-back.ts) and the turns running for them stopped
    // (conversations/people/stop-revoked.ts), each where the roster as it is now no longer allows it.
    readonly "access.revoked": {
        readonly email: string;
        // The tier they held before; absent where they were not on the roster, or nobody can say.
        readonly was?: MemberTier | undefined;
        // Hands back what a subscriber ends on it, for whoever changed the access; one that fails says so itself and hands
        // back what it did end.
        readonly ended?: ((ending: Promise<AccessEnded>) => void) | undefined;
    };
    // A request that can change who may reach what, or what of it is recorded, was served (audit/audit-http.ts
    // AUDITED_CHANGES), whether it changed that or not: told before its answer leaves, for whoever goes by what it
    // was told earlier (workspace/filesd/files-grants.ts).
    readonly "access.touched": { readonly route: string };
    // That same turn ended, exactly once; `error` only for a real failure, a stop ends it clean.
    readonly "turn.finished": {
        readonly conversationId: string;
        readonly prompt: string;
        // Who spoke it, as `run.settled` says it, and its last top-level prose, as `closing` there.
        readonly speaker?: TurnSpeaker | undefined;
        readonly closing?: string;
        readonly outcome: { readonly ok: boolean; readonly error?: string };
    };
    // A turn changed the main tree, by running on it or by landing there; `label` names that turn in the list of restore points.
    readonly "tree.changed": { readonly label: string };
    // A land wrote into the main tree, its books not kept yet and nothing announced: what reads the tree for the owner can
    // start on it now (git/review/coalesced-scan.ts). The land itself is announced as `agent.landed` once it is recorded.
    readonly "tree.written": { readonly conversationId: string };
    // A land threw rather than being refused, in the words and the code its card keeps (conversations/land/turn-landing.ts).
    readonly "land.broke": { readonly conversationId: string; readonly reason: string; readonly code?: string };
    // A land reached the main tree and its commit message is about to be asked for: `landing.described` follows, whatever
    // becomes of it. Until the asking shows on the card, this is the only sign that a message is coming.
    readonly "landing.describing": { readonly conversationId: string };
    // Landed work was taken back out of the main tree with no turn, or put back (conversations/land/undo/undo.ts): what each
    // repo's tree went from and to, for whatever carried the land somewhere else to follow it.
    readonly "landing.reversed": {
        readonly conversationId: string;
        readonly title?: string;
        readonly repos: readonly { readonly repo: string; readonly from: string; readonly tip: string }[];
    };
    // A land's commit message stopped being written (conversations/land/message/landed-subject.ts): `written`, on the card by
    // now; `failed`; or `withdrawn`, with nothing left to describe. What a commit queued on the message waits for.
    readonly "landing.described": { readonly conversationId: string; readonly outcome: "written" | "failed" | "withdrawn" };
    // Conversations were filed away (conversations/registry/archive.ts): nothing works in them until a person writes there
    // again, so what a gate still asked for one of them is asked for nobody (needs/queued/queued-need.ts).
    readonly "conversations.archived": { readonly ids: readonly string[] };
    // Conversations left the registry for good, discarded or purged (conversations/registry/archive.ts): whatever waited
    // on one of them, or on its copy of the workspace, waits for nothing now.
    readonly "conversations.forgotten": { readonly ids: readonly string[] };
    // A block was made (blocks/blocks-service.ts): work that waits for whoever it is on may be nobody's to do any more.
    readonly "block.made": { readonly block: string };
    // Somebody lifted a block (blocks/blocks-service.ts): what a source of problems was passed over for may be owed an
    // agent again.
    readonly "block.lifted": { readonly block: string };
    // A phone reported something its rules made it watch for (phones/rules/phone-rules.ts), as the automations listening to
    // phones read it. Published once it is on record, so a reaction that fails costs the wake and never the signal.
    readonly "phone.reported": ListenerMessage;
}

export type DomainEventName = keyof DomainEventMap;

export interface DomainEvents {
    // Synchronous: every subscriber runs before this returns, in the order it subscribed, so an announcement made before
    // another is reacted to before it too. A subscriber's throw or rejection is reported and never reaches the publisher.
    readonly publish: <K extends DomainEventName>(name: K, event: DomainEventMap[K]) => void;
    // Answers the unsubscribe.
    readonly subscribe: <K extends DomainEventName>(name: K, listener: (event: DomainEventMap[K]) => unknown) => () => void;
}

// Each event's subscribers, in the order they subscribed; one set per name, so a new event cannot go unheard.
type Subscribers = { readonly [K in DomainEventName]: Set<(event: DomainEventMap[K]) => unknown> };

export const createDomainEvents = (failed: (name: DomainEventName, error: unknown) => void): DomainEvents => {
    const subscribers: Subscribers = {
        workspace: new Set(),
        "run.settled": new Set(),
        "run.started": new Set(),
        "run.began": new Set(),
        "turn.awaiting": new Set(),
        "card.settled": new Set(),
        "need.settled": new Set(),
        "access.revoked": new Set(),
        "access.touched": new Set(),
        "turn.finished": new Set(),
        "tree.changed": new Set(),
        "tree.written": new Set(),
        "land.broke": new Set(),
        "landing.describing": new Set(),
        "landing.reversed": new Set(),
        "landing.described": new Set(),
        "conversations.archived": new Set(),
        "conversations.forgotten": new Set(),
        "phone.reported": new Set(),
        "block.made": new Set(),
        "block.lifted": new Set(),
    };
    return {
        // A subscriber added or removed during delivery waits for the next announcement.
        publish: (name, event) => {
            // oxlint-disable-next-line unicorn/no-useless-spread -- The spread snapshots the subscribers before delivery.
            for (const listener of [...subscribers[name]]) {
                try {
                    const answered = listener(event);
                    if (answered instanceof Promise) {
                        answered.catch((error: unknown) => failed(name, error));
                    }
                } catch (error) {
                    failed(name, error);
                }
            }
        },
        subscribe: (name, listener) => {
            subscribers[name].add(listener);
            return () => {
                subscribers[name].delete(listener);
            };
        },
    };
};
