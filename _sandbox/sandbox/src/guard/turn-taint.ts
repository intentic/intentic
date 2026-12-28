import { OUTSIDE_HOPS_MAX, type OutsideHop } from "@intentic/sandbox-contract/schemas/queued-need";

// One bit for the life of a turn: whether outside content has entered it, evidence for the judge rather than a verdict
// itself. Set at birth (a stranger's wake) or mid-turn (the first wrapped result); one-way, and dies with the turn, but
// for its source, which the conversation's next turn is born with unless a person's own message starts it
// (carriedTaintSource). Published, since two consult sites outside the generator need it: the wallet's payment gate and
// the host bridge.

export interface TurnTaint {
    // Whether outside content has entered this turn.
    readonly tainted: () => boolean;
    // First source sticks, named on the card: it's the one that could have planted an instruction.
    readonly source: () => string | undefined;
    // Called by the seams; idempotent, only the first call records a source.
    readonly mark: (source: string) => void;
}

export const createTurnTaint = (born?: string): TurnTaint => {
    let source = born;
    return {
        tainted: () => source !== undefined,
        source: () => source,
        mark: (from: string) => {
            source ??= from;
        },
    };
};

// Two sources are filed terse, by prefix, and only `taintWords` reads them back: a child on a runtime with no rulebook
// of its own (children.ts) and a message from a conversation outside this one's family (fleet-message.ts). Every other
// source is filed as the words a person reads.
export const RUNTIME_SOURCE = "runtime:";
const PEER_SOURCE = "agent:";

// Between a peer's id and the source its own turn had taken in. A turn stamp is never multi-line (it rides in a header),
// so the first newline is always this one, and a source carried over several hops nests behind it.
const PEER_CARRIED = "\n";

/**
 * The source a message from another conversation files: `from` alone when what its own turn took in could not be read
 * (a source filed before 2026-12-02 reads the same way), or with `carried`, the source that turn had taken in.
 */
export const peerTaintSource = (from: string, carried?: string): string =>
    carried === undefined ? `${PEER_SOURCE}${from}` : `${PEER_SOURCE}${from}${PEER_CARRIED}${carried}`;

// Where outside content came from, in the words a card, an agent and the safety judge read.
export const taintWords = (source: string): string => {
    if (source.startsWith(RUNTIME_SOURCE)) {
        return `the report of a subagent on ${source.slice(RUNTIME_SOURCE.length)}, a runtime with no permission rules of its own`;
    }
    if (source.startsWith(PEER_SOURCE)) {
        const peer = source.slice(PEER_SOURCE.length);
        const cut = peer.indexOf(PEER_CARRIED);
        const from = `a message from another conversation, \`${cut === -1 ? peer : peer.slice(0, cut)}\``;
        return cut === -1 ? from : `${from}, which had taken in ${taintWords(peer.slice(cut + PEER_CARRIED.length))}`;
    }
    return source;
};

/**
 * The same chain as hops, nearest first, for a card to draw (schemas/queued-need.ts `outsideFrom`): each conversation whose
 * message carried it, then where it first came in. A source past `max` hops ends on the words of the rest.
 */
export const taintHops = (source: string, max = OUTSIDE_HOPS_MAX): OutsideHop[] => {
    if (max > 1 && source.startsWith(RUNTIME_SOURCE)) {
        return [{ kind: "runtime", runtime: source.slice(RUNTIME_SOURCE.length) }];
    }
    if (max > 1 && source.startsWith(PEER_SOURCE)) {
        const peer = source.slice(PEER_SOURCE.length);
        const cut = peer.indexOf(PEER_CARRIED);
        const hop: OutsideHop = { kind: "conversation", handle: cut === -1 ? peer : peer.slice(0, cut) };
        return cut === -1 ? [hop] : [hop, ...taintHops(peer.slice(cut + PEER_CARRIED.length), max - 1)];
    }
    return [{ kind: "source", words: taintWords(source) }];
};

/**
 * The source another of the owner's own agents files for words `by` passes on from a turn that had taken in `source`: a
 * peer in its family (fleet-message.ts) or a parent to the child it spawns, sends to or answers (child-gates.ts).
 */
export const relayedTaintSource = (source: string, by: string): string => `${taintWords(source)}, relayed by \`${by}\``;

// A turn that never taints (bench run, helper one-shot); its own object keeps consult sites branch-free.
export const NO_TAINT: TurnTaint = { tainted: () => false, source: () => undefined, mark: () => {} };

// Live turns' taint bits by conversation, for consult outside the generator (the wallet's payment gate). Replaced each
// turn, cleared on settle; a stale tainted entry only asks more, the safe direction. A stale clean one would vouch for a
// turn that is over, so the one reader that lets "clean" loosen anything (a peer's message, fleet-message.ts) also asks
// for a live run behind it.
const live = new Map<string, TurnTaint>();

// Whether anybody is watching the live turn, published for the host bridge's own outside-generator judge call. Defaults
// to unattended for a conversation with no live turn, both safe and true.
const attended = new Set<string>();

// What each conversation's last settled turn had taken in, kept past its settle for the next turn (carriedTaintSource);
// a turn that starts takes its place, since it is born with whatever it carries on.
const settled = new Map<string, string>();

export const publishTurnTaint = (conversationId: string, taint: TurnTaint, unattended = false): void => {
    live.set(conversationId, taint);
    settled.delete(conversationId);
    if (unattended) {
        attended.delete(conversationId);
    } else {
        attended.add(conversationId);
    }
};

/** Drops everything known of the conversation's turns' taint, the settled one's included: a suite's reset. */
export const clearTurnTaint = (conversationId: string): void => {
    live.delete(conversationId);
    attended.delete(conversationId);
    settled.delete(conversationId);
};

/** The live turn settled: its bit is dropped, and what it had taken in is kept for the next turn (carriedTaintSource). */
export const settleTurnTaint = (conversationId: string): void => {
    const source = live.get(conversationId)?.source();
    clearTurnTaint(conversationId);
    if (source !== undefined) {
        settled.set(conversationId, source);
    }
};

/**
 * Files what a turn that ran elsewhere had taken in as the conversation's last: one off its runner, whose bit lived there,
 * goes on here in a turn the sandbox starts (loops/asked-move.ts), which would otherwise be born clean.
 */
export const carryTurnTaint = (conversationId: string, source: string): void => {
    settled.set(conversationId, source);
};

/**
 * What the conversation's last turn had taken in, for the next turn to be born with: read when no turn of it is live,
 * from the settled record, or from a published bit a runtime left in place past its turn (the Claude Code loop's). The
 * session that turn ran in still holds the outside content, so a turn that continues it without a person's own words
 * (its background job's or watch's wake, a child's report, a re-run) has taken it in too (turn-safety.ts bornTaint).
 * Before 2026-12-02 the bit died with the turn, so a turn that ran `sleep 1 &` and ended woke clean on the job's exit.
 */
export const carriedTaintSource = (conversationId: string): string | undefined => live.get(conversationId)?.source() ?? settled.get(conversationId);

export const conversationUnattended = (conversationId: string): boolean => !attended.has(conversationId);

// Whether the live turn in this conversation has taken in outside content; unknown conversation reads false.
export const conversationTainted = (conversationId: string): boolean => live.get(conversationId)?.tainted() ?? false;

// What first brought outside content into the live turn, for a caller that wants to name the source.
export const conversationTaintSource = (conversationId: string): string | undefined => live.get(conversationId)?.source();

/** A live turn's taint as read: what it has taken in, `source` undefined for none. */
export interface LiveTaint {
    readonly source: string | undefined;
}

/**
 * The live turn's taint, or undefined when the conversation has no live turn to read: for a caller that must tell a
 * clean turn from one it cannot see, and fail closed on the second (a peer's message, fleet-message.ts).
 */
export const conversationLiveTaint = (conversationId: string): LiveTaint | undefined => {
    const taint = live.get(conversationId);
    return taint === undefined ? undefined : { source: taint.source() };
};

// A source in words cut for another sandbox to carry on (a linked task's `tainted`).
const carriedWords = (source: string | undefined): string | undefined => (source === undefined ? undefined : taintWords(source).slice(0, 500));

/** What a conversation's live turn has taken in, in words another sandbox carries on: what it says goes out with them. */
export const conversationTaintWords = (conversationId: string): string | undefined => carriedWords(conversationTaintSource(conversationId));

/** What a conversation's live or last turn had taken in, in the same words: what its report goes out with. */
export const carriedTaintWords = (conversationId: string): string | undefined => carriedWords(carriedTaintSource(conversationId));

// Marks the live turn's taint from outside the generator (the child service's composition seam): a child beyond every
// gate taints its parent too. No live turn is a no-op.
export const markConversationTaint = (conversationId: string, source: string): void => {
    live.get(conversationId)?.mark(source);
};
