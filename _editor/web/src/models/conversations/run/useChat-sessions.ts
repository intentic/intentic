import { type Backoff, createBackoff } from "@intentic/base/async";
import type { MatchSnippet } from "@intentic/sandbox-contract/schemas/agent-search";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { sandboxRef, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useDevice } from "@intentic/ui";
import { watch } from "vue";
import { reloadOnHotUpdate } from "../../../app/hotReload";
import { whenIdle } from "../../../lib/whenIdle";
import {
    agentTranscript,
    type AgentTranscript,
    freshAgentTranscript,
    type TranscriptPagePrompt,
    transcriptSince,
} from "../transcript/agentTranscript";
import type { RecordCursor } from "../transcript/transcriptState";
import { storedOutbox, storeOutbox } from "../session/sendOutbox";
import type { Conversation } from "../session/conversation";
import { activeId, conversations, scopedSandboxId, setConversations, whileOpen } from "../tabs/useChat-tabs";
import { sealedFrom } from "./sealedReads";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";

// One past conversation in the sandbox's SDK session store, for the history menu.
export interface ChatSession {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: number;
    // Why a search matched: the hit line and which side said it; absent unfiltered or on a title match.
    readonly snippet?: MatchSnippet;
}

const { reachable } = useSandbox();

// Past conversations from the sandbox's session store, loaded on demand for the history menu.
export const sessions = sandboxShallowRef<ChatSession[]>(() => []);
// Why the last history read failed; the menu says it instead of "no previous chats" over a list it never got.
export const sessionsFailure = sandboxRef<string | undefined>(() => undefined);

// How long a history search box waits for typing to pause before it asks (ChatTabs, ChatSwitcherSheet): one request
// per burst of keys, each of which would otherwise abort the one before it.
export const SEARCH_SETTLE_MS = 200;

// Refreshes the history list from the session store; a query filters by title or content server-side. Each
// call aborts the one before it, so a burst of keystroke-driven searches can't land out of order, and so does a
// switch, whose history is another store's.
const sessionsLoad = sandboxValue<AbortController | undefined>(
    () => undefined,
    (load) => load?.abort(),
);
export const loadSessions = async (query?: string): Promise<void> => {
    sessionsLoad.value?.abort();
    const controller = new AbortController();
    sessionsLoad.value = controller;
    try {
        sessions.value = (await sandboxRpc.sessions.list(query ? { query } : {}, { signal: controller.signal })).sessions;
        sessionsFailure.value = undefined;
    } catch (error) {
        // Our own abort means a newer read owns the menu; anything else is this read's failure to say.
        if (!controller.signal.aborted) {
            sessionsFailure.value = messageOr(error, t(`chat.chatSessions.couldntReadPastChats`));
        }
    }
};

// A session's transcript from the daemon's store; asks the conversation's own box, since a session lives on the runtime
// that minted it.
const readSession = async (conversation: Conversation, id: string): Promise<TranscriptRow[]> =>
    (await sandboxRpc.sessions.get({ id }, { context: { at: conversation.box.value } })).messages;

// What a read that did not answer says of itself when it says nothing (errorMessage's fallback).
const noAnswer = (): string => t(`chat.chatSessions.noAnswer`);

// Reads a session's transcript for the history menu, into a tab with nothing painted. Undefined means the read failed,
// which the error line says with the read's own reason.
export const fetchTranscript = async (conversation: Conversation, id: string): Promise<TranscriptRow[] | undefined> => {
    try {
        return await readSession(conversation, id);
    } catch (error) {
        conversation.error.value = `${t(`chat.chatPaneTurns.couldntOpen`)} ${messageOr(error, noAnswer())}`;
        return undefined;
    }
};

// A hydrating read that did not answer: said beside the transcript (TranscriptView.refresh), never as the error line,
// which put "Could not open that conversation." in red under a transcript already painted. `reason` is the read's own
// words, when it had any. Undefined, for the caller.
const readFailed = (conversation: Conversation, reason?: string): undefined => {
    conversation.transcript.refresh.value = reason === undefined ? { kind: `failed` } : { kind: `failed`, reason };
    return undefined;
};

// Tabs whose next transcript read skips the cache, which would hand back the read that hung (retryHydrate).
const askFresh = new WeakSet<Conversation>();

// One read of the conversation's record. With a cursor (recordCursor: where this window's copy of the record ends), only
// what the record gained since, never cached, since only this window holds that cursor. Without one, the cached opening
// page shared across a card being warmed and one just opened, archived agents included. A failure surfaces on the
// conversation and returns undefined so the caller retries; `gone` passes through. Only the tab's newest pass (`current`)
// may say it failed: a read a retry replaced while it hung would otherwise mark a transcript the newer one already
// painted as unreadable, and nothing would clear it.
const fetchAgentTranscript = async (
    conversation: Conversation,
    current: () => boolean,
    cursor: RecordCursor | undefined,
): Promise<AgentTranscript | undefined> => {
    const fresh = askFresh.has(conversation);
    askFresh.delete(conversation);
    const { conversationId } = conversation;
    try {
        if (cursor !== undefined) {
            return await transcriptSince(conversationId, cursor, conversation.box.value);
        }
        return await (fresh ? freshAgentTranscript : agentTranscript)(conversationId, conversation.box.value);
    } catch (error) {
        return current() ? readFailed(conversation, messageOr(error, noAnswer())) : undefined;
    }
};

/* ONE WAY A CONVERSATION CATCHES UP WITH ITS SANDBOX: read the record from where this window's copy of it ends, then
   follow the run that is live. Every reason to look again (opening the chat, the sandbox coming back, a page waking, the
   roster saying a turn started or settled, a run this window followed ending) asks for this same pass; passes never
   overlap, and one asked for while another runs is run once more after it (hydrateOnce).

   Where the rows name themselves (TranscriptRow.rowId), the read is a cursor's: only what the record gained, added where
   it belongs, so a live run's rows stand and the read can come first, and the sandbox says on the same answer whether
   a run is live (`live`), so an attach is made only to follow one. A rewind elsewhere answers with the whole latest page
   instead. A sandbox from before says none of that; for it the pass is what it always was: the record read whole, and
   a run looked for by attaching. False means the round-trip failed; the caller retries (retryLater). `current` says
   whether this pass is still the tab's newest, the only one whose ending may move its loading mark. */
const hydrate = async (conversation: Conversation, current: () => boolean): Promise<boolean> => {
    // Must run before attaching, or the live turn paints over an empty transcript and clobbers the mirror.
    await conversation.transcript.paintCached();
    // A draft the daemon never filed has no record or run to read; the roster registering it re-hydrates (paneAttach).
    // Nor has one sealed from this reader, whose gate stands in its place (SealGate) until a reader lets them in.
    if ((!conversation.registered.value && conversation.session.value === undefined) || sealedFrom(conversation.conversationId)) {
        return true;
    }
    // Whether anything is there already, not whether this call put it there (the sweep may have painted it).
    const seeded = conversation.transcript.messages.value.length === 0;
    // Only case with nothing to show meanwhile: report loading rather than inviting a fresh start.
    conversation.transcript.loading.value = seeded;
    let hydrated = false;
    try {
        if (seeded || conversation.transcript.cursor() !== undefined) {
            // The record first, then the run: a cursor's read never touches a live run's rows, and with nothing painted
            // the run's head would otherwise land on an empty transcript.
            const read = await replayStoredSession(conversation, current);
            const live = read.told ? await followLive(conversation, read.live) : await conversation.turn.reattach();
            if (live === undefined) {
                return attachUnasked(conversation, current);
            }
            hydrated = read.answered;
            return hydrated;
        }
        // A mirror painted with no cursor (a sandbox from before row ids): the run first, since reading the record whole
        // can only redraw what a live run has not finished, and with nothing running, the record whole.
        const live = await conversation.turn.reattach();
        if (live === undefined) {
            return attachUnasked(conversation, current);
        }
        hydrated = live ? true : (await replayStoredSession(conversation, current)).answered;
        return hydrated;
    } finally {
        // Nothing painted and another try on its way is still loading, not the empty invitation to start a chat.
        if (current()) {
            conversation.transcript.loading.value = !hydrated && conversation.transcript.messages.value.length === 0 && retryComing(conversation);
        }
    }
};

// The run a read said is live, followed; nothing live (or a stream already following) is nothing to attach to.
const followLive = async (conversation: Conversation, live: string | undefined): Promise<boolean | undefined> =>
    live === undefined || conversation.turn.streaming.value ? false : conversation.turn.attachLive(live);

// An attach that never reached the daemon: whether a turn runs was never asked, so this is not hydrated whatever the
// record said (a first turn still running has no record yet, and reading this as "nothing running" drew an empty chat
// over it). Said beside the transcript unless a read already said so. False, for the caller to retry.
const attachUnasked = (conversation: Conversation, current: () => boolean): false => {
    if (current() && conversation.transcript.refresh.value?.kind !== `failed`) {
        readFailed(conversation);
    }
    return false;
};

// The rows of the tab's own SDK session, read from that separate store: `none` without one, undefined when the read
// failed, which only the tab's newest pass says (fetchAgentTranscript).
const sessionRows = async (conversation: Conversation, current: () => boolean): Promise<TranscriptRow[] | `none` | undefined> => {
    const session = conversation.session.value;
    if (session === undefined) {
        return `none`;
    }
    try {
        return await readSession(conversation, session.id);
    } catch (error) {
        return current() ? readFailed(conversation, messageOr(error, noAnswer())) : undefined;
    }
};

// What one read of the record said: whether the sandbox answered at all, and, where it says so (`told`, a sandbox that
// reads forward), the run live in the conversation now.
interface RecordRead {
    readonly answered: boolean;
    readonly told: boolean;
    readonly live?: string | undefined;
}
const UNANSWERED: RecordRead = { answered: false, told: false };
const answeredWith = (transcript: Exclude<AgentTranscript, `gone`> | undefined): RecordRead =>
    transcript?.through === undefined ? { answered: true, told: false } : { answered: true, told: true, live: transcript.live };

// What a registered conversation's record said to one read of it: unanswered; the conversation gone; what the record
// gained since this window's cursor, already merged in; or a page to redraw the transcript from.
type RecordAnswer =
    | { readonly kind: `unanswered` }
    | { readonly kind: `gone` }
    | { readonly kind: `merged`; readonly read: RecordRead }
    | { readonly kind: `page`; readonly transcript: Exclude<AgentTranscript, `gone`> };

// Reads the record from this window's cursor where it has one, else its latest page; `whole` reads the latest page
// whatever the cursor says. A forward read that carried on is merged here, whatever runs: it only adds what the record
// gained. A row the cursor named that this window no longer holds (a rewind here while the read was out) is mended by
// reading the record whole.
const readRecord = async (conversation: Conversation, current: () => boolean, whole: boolean): Promise<RecordAnswer> => {
    const cursor = whole ? undefined : conversation.transcript.cursor();
    const phase = conversation.turn.phase.value;
    const transcript = await fetchAgentTranscript(conversation, current, cursor);
    if (transcript === undefined) {
        return { kind: `unanswered` };
    }
    if (transcript === `gone`) {
        // A named 404 means the daemon dropped this id; an archive or lost stream don't. Unlatched, it's an
        // ordinary draft: empty, the sweep takes it; with a transcript, it stays open and re-registers on send.
        conversation.registered.value = false;
        setConversations(conversations.value, activeId.value, `unlatch-registered`);
        return { kind: `gone` };
    }
    // Session as the daemon actually has it; the tab's own picks would drift the moment account/provider/harness
    // switches mid-chat. No session in the record leaves the tab's existing ref alone.
    if (transcript.session !== undefined) {
        conversation.selection.apply({ kind: `bindSession`, session: transcript.session });
    }
    if (cursor === undefined || transcript.continuous !== true) {
        return { kind: `page`, transcript };
    }
    conversation.transcript.refresh.value = undefined;
    if (!conversation.transcript.mergeRecorded(transcript.messages, cursor)) {
        return readRecord(conversation, current, true);
    }
    // A turn that started here while the read was out owns its ending, even if it has already settled.
    if (current() && conversation.turn.phase.value === phase) {
        conversation.failures.adoptEnding(transcript.ending);
    }
    return { kind: `merged`, read: answeredWith(transcript) };
};

// Brings the transcript level with the daemon's own record, the only copy surviving a device with no mirror: what the
// record gained since this window's cursor, added, or its latest page, redrawn. Unanswered means the read failed, not
// that there's nothing to show. Asked for every provider now. A pass no longer the tab's newest (`current`) never says
// the read failed; any answer still paints, since the sandbox answered.
const replayStoredSession = async (conversation: Conversation, current: () => boolean): Promise<RecordRead> => {
    const phase = conversation.turn.phase.value;
    // Fleet conversations resolve by identity, not session id; adopt whatever session supplied it.
    let restored: TranscriptRow[] | undefined;
    // Position of these rows in the daemon's record; absent for the SDK-session fallback, which has none.
    let page: { readonly from: number; readonly more: boolean; readonly prompt?: TranscriptPagePrompt } | undefined;
    // The page read, for what it says beside its rows: how the last turn ended (applied once the transcript below is in
    // place, see TurnFailures.adoptEnding), and the run live now.
    let transcript: Exclude<AgentTranscript, `gone`> | undefined;
    if (conversation.registered.value) {
        const answer = await readRecord(conversation, current, false);
        if (answer.kind === `unanswered`) {
            return UNANSWERED;
        }
        if (answer.kind === `merged`) {
            return answer.read;
        }
        if (answer.kind === `page`) {
            transcript = answer.transcript;
            restored = transcript.messages;
            page =
                transcript.prompt === undefined
                    ? { from: transcript.from, more: transcript.more }
                    : { from: transcript.from, more: transcript.more, prompt: transcript.prompt };
        }
    }
    // Not an else: a tab that lost its agent may still have an SDK session readable in that separate store.
    if (restored === undefined) {
        const fallback = await sessionRows(conversation, current);
        if (fallback === `none`) {
            return answeredWith(transcript);
        }
        if (fallback === undefined) {
            return UNANSWERED;
        }
        restored = fallback;
    }
    // The sandbox answered: whatever an earlier read left said beside the transcript no longer holds.
    conversation.transcript.refresh.value = undefined;
    // A record read can only delete a live turn: the daemon writes it on settle, so a redraw skips while
    // streaming. An empty replay is absence, not a transcript, and must not blank an already-painted or cached one.
    if (restored.length > 0 && !conversation.turn.streaming.value) {
        conversation.transcript.restoreMessages(restored, page);
    }
    // Applied last, over a painted transcript. A newer local turn owns its ending; a session-store fallback has no
    // verdict about the conversation's hold. An actual record with no ending clears an obsolete offer.
    if (transcript !== undefined && current() && conversation.turn.phase.value === phase) {
        conversation.failures.adoptEnding(transcript.ending);
    }
    return answeredWith(transcript);
};

// The pass in flight, cleared once it ends either way (unlike `hydrating`, done for good), so it can be waited on.
const hydrateInFlight = new WeakMap<Conversation, Promise<void>>();

// Each tab's newest pass, by number: a retry may replace a pass while it hangs, and only the newest speaks for the tab.
const passes = new WeakMap<Conversation, number>();

// Tabs asked to catch up again while a pass was in flight: that pass may have read the record before what was asked
// about happened, so one more runs once it ends, however many asks came meanwhile.
const askedAgain = new WeakSet<Conversation>();

// Hydrates a tab once, holding the in-flight mark while the daemon answers. Exported for the pane's fleet
// watcher, which calls it whenever the fleet reports a change to a conversation this tab didn't stream itself. An ask
// while a pass is in flight is kept for after it where the tab reads the record by cursor, which costs only what changed;
// a tab reading it whole lets the pass in flight stand for it, as it always has.
export const hydrateOnce = (conversation: Conversation): void => {
    if (hydrateInFlight.has(conversation)) {
        if (conversation.transcript.cursor() !== undefined) {
            askedAgain.add(conversation);
        }
        return;
    }
    hydrating.add(conversation);
    const mine = (passes.get(conversation) ?? 0) + 1;
    passes.set(conversation, mine);
    const current = (): boolean => passes.get(conversation) === mine;
    const pass = (async (): Promise<void> => {
        let hydrated = false;
        try {
            hydrated = await hydrate(conversation, current);
        } catch (error) {
            // Logged, since a tab that never fills says nothing; the pane says the read failed rather than going blank.
            console.warn(`hydrateOnce: ${conversation.conversationId} did not hydrate`, error);
            if (current()) {
                readFailed(conversation, messageOr(error, noAnswer()));
            }
        }
        if (!current()) {
            return;
        }
        if (hydrated) {
            answered(conversation);
            // The sandbox answered: whatever waited to go out goes now.
            if (conversation.turn.outbox.entries.value.length > 0) {
                void conversation.turn.outbox.flush();
            }
            return;
        }
        hydrating.delete(conversation);
        retryLater(conversation);
    })().finally(() => {
        // Only its own mark: a retry may have replaced it with a newer pass while this one hung.
        if (hydrateInFlight.get(conversation) === pass) {
            hydrateInFlight.delete(conversation);
            if (askedAgain.delete(conversation) && conversations.value.includes(conversation)) {
                hydrateOnce(conversation);
            }
        }
    });
    hydrateInFlight.set(conversation, pass);
};

// A tab's failed passes since the last one that answered, and the retry waiting to run. A failed pass is asked again on a
// climbing wait rather than only on a reachability flip, which never comes when the app thinks the sandbox is reachable
// all along (after a wake, every read on the dead route waited out its deadline while the footer said online).
interface Retrying {
    readonly ladder: Backoff;
    tries: number;
    timer?: ReturnType<typeof setTimeout>;
}
const retrying = new WeakMap<Conversation, Retrying>();
// About a minute and a half of asking (2 s, doubling to 30 s), after which the pane's Retry is the reader's to press.
const RETRY_TRIES = 6;

// Whether a failed pass is asked again by itself: online (offline, the reachability flip asks) and tries left.
const retryComing = (conversation: Conversation): boolean => reachable.value && (retrying.get(conversation)?.tries ?? 0) < RETRY_TRIES;

const retryLater = (conversation: Conversation): void => {
    if (!retryComing(conversation)) {
        return;
    }
    const entry = retrying.get(conversation) ?? { ladder: createBackoff({ floorMs: 2_000, capMs: 30_000 }), tries: 0 };
    retrying.set(conversation, entry);
    entry.tries += 1;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
        // A tab since closed, or one a stream or another pass already took, is left alone.
        if (conversations.value.includes(conversation) && !conversation.turn.streaming.value && !hydrating.has(conversation)) {
            hydrateOnce(conversation);
        }
    }, entry.ladder.next());
};

// A pass that answered: the ladder starts over, and nothing is left to say beside the transcript.
const answered = (conversation: Conversation): void => {
    clearTimeout(retrying.get(conversation)?.timer);
    retrying.delete(conversation);
    conversation.transcript.refresh.value = undefined;
};

// The reader's Retry on a transcript that has been loading far too long: a new pass even while the old one still hangs
// (a read stuck behind a queue of slow requests answers nothing, so waiting on it is what left "still fetching" up for
// minutes). The old pass is left to finish or fail on its own; whichever answers paints. A press starts the ladder over.
export const retryHydrate = (conversation: Conversation): void => {
    clearTimeout(retrying.get(conversation)?.timer);
    retrying.delete(conversation);
    askFresh.add(conversation);
    hydrateInFlight.delete(conversation);
    hydrateOnce(conversation);
};

// A shown chat after the page slept a long while: what it shows may be minutes old and the reads queued before the
// sleep may never answer, so it is asked again past the cache, saying "Reconnecting…" over what is painted until the
// sandbox answers. A live stream is its own freshest copy, and recovers by itself.
export const refreshAfterSleep = (conversation: Conversation): void => {
    if (conversation.turn.streaming.value) {
        return;
    }
    conversation.transcript.refresh.value = { kind: `reconnecting` };
    retryHydrate(conversation);
};

// Resolves once a tab shows what it holds, painted or hydrated with nothing to paint: a turn opened sooner sits on a
// blank transcript the daemon's record won't redraw, since a redraw refuses a live turn (replayStoredSession).
export const transcriptShown = (conversation: Conversation): Promise<void> => {
    const pass = hydrateInFlight.get(conversation);
    if (pass === undefined || conversation.transcript.messages.value.length > 0) {
        return Promise.resolve();
    }
    return new Promise((shown) => {
        const painted = watch(
            () => conversation.transcript.messages.value.length > 0,
            (drawn) => {
                if (drawn) {
                    painted();
                    shown();
                }
            },
        );
        void pass.finally(() => {
            painted();
            shown();
        });
    });
};

// Tabs already hydrated (attach-first, then session fallback); done, not in-flight (see hydrateInFlight).
const hydrating = new WeakSet<Conversation>();
// Cached-transcript tabs, not daemon-confirmed; they still hydrate, so the guard below isn't fooled.
const painted = new WeakSet<Conversation>();

// THE CHAT IN FRONT FIRST, THE REST AT IDLE, on a phone. Every restored tab painted its mirror and fetched its record at
// once — an IndexedDB read, a transcript page of up to 2 MB validated on the main thread, rows built for each — though a
// phone shows one chat at a time: its start paid for every tab the reader had left open. There the tab in front goes
// first and each other follows in an idle moment of its own, so all of them are still ready by the time anyone switches.
const { mobile, coarse } = useDevice();
const inFrontFirst = <T>(each: (conversation: Conversation) => T): void => {
    const front = conversations.value.find((conversation) => conversation.conversationId === activeId.value);
    const rest = conversations.value.filter((conversation) => conversation !== front);
    if (!(mobile.value || coarse.value)) {
        for (const conversation of [...(front === undefined ? [] : [front]), ...rest]) {
            each(conversation);
        }
        return;
    }
    if (front !== undefined) {
        each(front);
    }
    const next = (): void => {
        const conversation = rest.shift();
        if (conversation === undefined) {
            return;
        }
        each(conversation);
        whenIdle(next);
    };
    whenIdle(next);
};

/* A DESKTOP'S TABS CATCH UP A FEW AT A TIME (2026-12-26). Each load and each return of the sandbox asked for every open
   tab's record in the same second: with some fifty open the daemon had fifty pages of transcript to read at once, each took
   eight to ten seconds, and so did every other read made meanwhile, the section just pressed on the rail included. The
   chats on screen still go at once. The rest wait behind them, CATCH_UPS_AT_ONCE together, painted from their mirrors as
   they stand; one brought to the front goes there and then. */
const CATCH_UPS_AT_ONCE = 3;
// A read that hangs gives its place up after this long; the tab's own retry sees to it (retryLater).
const CATCH_UP_HOLDS_MS = 10_000;
const behind = new Set<Conversation>();
let catchingUp = 0;

const onShow = (conversation: Conversation): boolean => conversation.conversationId === activeId.value || conversation.transcript.panes.value > 0;

// Once a tab's pass has read what it came for: it ended, or it follows a live run, which it does until that run is over.
const readOrFollowing = (conversation: Conversation): Promise<void> =>
    new Promise((resolve) => {
        const done = (): void => {
            clearTimeout(timer);
            following();
            resolve();
        };
        const timer = setTimeout(done, CATCH_UP_HOLDS_MS);
        const following = watch(conversation.turn.streaming, (live) => {
            if (live) {
                done();
            }
        });
        void (hydrateInFlight.get(conversation) ?? Promise.resolve()).finally(done);
    });

const nextBehind = (): void => {
    while (catchingUp < CATCH_UPS_AT_ONCE) {
        const [conversation] = behind;
        if (conversation === undefined) {
            return;
        }
        behind.delete(conversation);
        // Closed, begun by itself, or left for the next time the sandbox is back.
        if (!reachable.value || conversation.turn.streaming.value || !conversations.value.includes(conversation)) {
            continue;
        }
        catchingUp += 1;
        hydrateOnce(conversation);
        void readOrFollowing(conversation).then(() => {
            catchingUp -= 1;
            nextBehind();
        });
    }
};

const catchUp = (conversation: Conversation): void => {
    if (mobile.value || coarse.value || onShow(conversation)) {
        behind.delete(conversation);
        hydrateOnce(conversation);
        return;
    }
    behind.add(conversation);
};

watch(activeId, () => {
    for (const conversation of behind) {
        if (onShow(conversation)) {
            catchUp(conversation);
        }
    }
});

// Paints every restored tab from the local mirror immediately, without waiting on reachability: a reopened
// chat is readable before any round-trip (see transcriptCache). At load, and each time a sandbox's tabs come back.
// The words each tab was still waiting to send when the page last closed come back with it, drawn after its mirror
// (a bubble drawn first would read as a painted transcript, and the mirror would never paint).
const outboxAdopted = new WeakSet<Conversation>();
watch(
    scopedSandboxId,
    (sandboxId) => {
        inFrontFirst((conversation) => {
            void conversation.transcript.paintCached().then((didPaint) => {
                if (didPaint) {
                    painted.add(conversation);
                }
                if (sandboxId !== undefined && !outboxAdopted.has(conversation)) {
                    outboxAdopted.add(conversation);
                    conversation.turn.outbox.adopt(storedOutbox(sandboxId, conversation.conversationId));
                }
            });
        });
    },
    { immediate: true },
);

// The sandbox reachable again, or tabs opened: each tab not yet caught up does so, and a tab reading the record by cursor
// does so on every return, since what it missed while away costs only its own rows to read. A tab reading it whole is
// left to its roster's changes rather than reading every chat whole on each reconnect.
watch([reachable, conversations], ([isReachable], [wasReachable]) => {
    if (!isReachable) {
        return;
    }
    // Words that waited for the sandbox go now, whatever else each tab does, ahead of a try the outage left hanging.
    for (const conversation of conversations.value) {
        void conversation.turn.outbox.flush({ afresh: !wasReachable });
    }
    inFrontFirst((conversation) => {
        const caughtUp = (conversation.transcript.messages.value.length > 0 && !painted.has(conversation)) || hydrating.has(conversation);
        if (conversation.turn.streaming.value || (caughtUp && conversation.transcript.cursor() === undefined)) {
            return;
        }
        catchUp(conversation);
    });
    nextBehind();
});

// Two watches per tab, let go with the tab. A run this window followed has ended: the record now holds it (its rows'
// places, the rewind points on its prompt) and says whatever the conversation does next, one read away; only for a tab
// reading by cursor, since one reading whole learns it from its roster, as it always did. And the words a tab waits to
// send are saved as they change, beside its tab, so a reload or an update does not lose them.
whileOpen((conversation) => {
    const ended = watch(
        () => conversation.turn.streaming.value,
        (live, was) => {
            if (was && !live && conversation.transcript.cursor() !== undefined) {
                hydrateOnce(conversation);
            }
        },
    );
    const saved = watch(
        () => conversation.turn.outbox.entries.value,
        (entries) => {
            const sandboxId = scopedSandboxId.value;
            if (sandboxId !== undefined) {
                storeOutbox(sandboxId, conversation.conversationId, entries);
            }
        },
    );
    return () => {
        ended();
        saved();
    };
});

// Attaches a tab to a turn this browser didn't start (e.g. a workflow step whose turn begins before the tab
// hydrates). Driven by the roster stream, for a tab with nothing painted yet; one a pane shows follows whatever run its
// card names by itself (paneAttach.ts), the sandbox's own re-run of a turn that stopped short among them.
export const attachStarted = (ids: ReadonlySet<string>): void => {
    for (const conversation of conversations.value) {
        if (ids.has(conversation.conversationId) && !conversation.turn.streaming.value && conversation.transcript.messages.value.length === 0) {
            hydrateOnce(conversation);
        }
    }
};

// Singleton per window: a hot update re-running this module would mint a second hydration ledger beside the
// one still in use.
reloadOnHotUpdate(import.meta.hot);
