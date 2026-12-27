// What the next Send press means, asserted as precedence: every state below can hold alongside the ones under it (a plan
// pending while a turn streams while an edit is armed), and these pin the order that resolves them.
// tests/composerIntent.properties.test.ts pins that no two readings contradict each other.
import {
    bookable,
    type ComposerSituation,
    continueBookable,
    continueOffered,
    continueVisible,
    reopenPressOf,
    sendable,
    sendAnyway,
    sendHintFor,
    type SendIntent,
    sendIntentOf,
    sendRefusal,
    waitsForReopen,
} from "./composerIntent";

// A settled chat with an account, an empty box and nothing armed: every case states the part it is about.
const chat = (state: Partial<ComposerSituation> = {}): ComposerSituation => ({
    staged: false,
    attached: false,
    uploading: false,
    uploadFailed: false,
    voiceAgent: false,
    editing: false,
    pendingPlan: false,
    streaming: false,
    awaitingDecision: false,
    waitingOnYou: false,
    steerable: false,
    pickUp: undefined,
    queued: 0,
    connected: true,
    spentUntil: undefined,
    ...state,
});
const sends = (state: ComposerSituation): boolean => sendable(state, sendIntentOf(state), sendRefusal(state));

const live = { streaming: true, steerable: true } as const;
const spent = { spentUntil: 5_000 } as const;
const stopped = { pickUp: { ready: true } } as const;

it.each<[SendIntent, Partial<ComposerSituation>]>([
    [`idle`, {}],
    [`queue`, { streaming: true }],
    [`steer`, live],
    // A card outranks steering: those messages only sit in the queue because the turn is parked.
    [`parked`, { ...live, awaitingDecision: true }],
    // The agents list says so before this window has drawn the card (a tab left open for hours).
    [`parked`, { waitingOnYou: true }],
    [`parked`, { waitingOnYou: true, ...spent }],
    // Words typed while a question waits answer it now; held behind the card, a reader whose answer was none of the
    // options had to pick one to be heard (2026-11-03).
    [`answer`, { ...live, awaitingDecision: true, pendingAsk: true }],
    [`answer`, { waitingOnYou: true, pendingAsk: true, later: true }],
    // The same for what the last reply asked, on the line over the box; a time the reader picked is a message's.
    [`answer`, { answering: true }],
    [`answer`, { ...spent, answering: true }],
    [`later`, { answering: true, later: true }],
    // A plan awaiting an answer turns the box into the revision field, whatever the turn does.
    [`plan`, { streaming: true, waitingOnYou: true, pendingPlan: true }],
    [`plan`, { ...spent, later: true, pendingPlan: true }],
    // Pointing at a message wins over every standing posture; the agent's voice is not a turn at all.
    [`edit`, { streaming: true, waitingOnYou: true, pendingPlan: true, editing: true }],
    [`edit`, { ...spent, later: true, editing: true }],
    [`place`, { ...live, later: true, pendingPlan: true, editing: true, voiceAgent: true }],
    // A picked time books the send whatever the chat is doing.
    [`later`, { ...live, later: true, awaitingDecision: true }],
    [`later`, { ...spent, later: true, waitingOnYou: true }],
    // A live turn takes the words or queues them: the allowance is that turn's business, not this press's.
    [`scheduled`, spent],
    [`queue`, { ...spent, streaming: true }],
    [`steer`, { ...spent, ...live }],
])(`means %s for %o`, (intent, state) => {
    expect(sendIntentOf(chat(state))).toBe(intent);
});

it.each<[boolean, string, Partial<ComposerSituation>]>([
    [false, `nothing to send`, {}],
    [true, `words`, { staged: true }],
    [true, `words answering a question`, { ...live, pendingAsk: true, staged: true }],
    [false, `no words answering a question`, { ...live, pendingAsk: true }],
    // The bare presses that send something other than the draft, and what they may not be spent on.
    [true, `a stopped turn's Continue`, stopped],
    [true, `the queue`, { queued: 2 }],
    [false, `an empty edit over a stopped turn`, { ...stopped, editing: true }],
    [false, `a blank placement over a queue`, { queued: 2, voiceAgent: true }],
    // A button that reads as a time never continues or flushes the queue now.
    [true, `words booked for later`, { later: true, staged: true }],
    [false, `an empty booking over a stopped turn`, { ...stopped, later: true }],
    [false, `an empty booking over a queue`, { queued: 1, later: true }],
    [true, `words on a spent account`, { ...spent, staged: true }],
    [false, `a queue on a spent account`, { ...spent, queued: 1 }],
    // Refused as the daemon would refuse it.
    [false, `words with a file going up`, { staged: true, uploading: true }],
    [false, `words with a failed upload`, { staged: true, uploadFailed: true }],
    [false, `an edit while a turn holds the conversation`, { staged: true, editing: true, streaming: true }],
    [false, `the agent's voice into a live turn`, { staged: true, voiceAgent: true, streaming: true }],
    [false, `the agent's voice over a plan`, { staged: true, voiceAgent: true, pendingPlan: true }],
    [false, `the agent's voice with a file`, { staged: true, voiceAgent: true, attached: true }],
    [true, `your own words over a plan with a file`, { staged: true, pendingPlan: true, attached: true }],
])(`Send goes: %s for %s`, (goes, _name, state) => {
    expect(sends(chat(state))).toBe(goes);
});

// A reading is a guess (resets come early, a meter rounds to 0 %), so it never refuses a press: an edit there used to be
// refused outright, with no way to send it (2026-12-07).
it(`never refuses over an account reading: a press goes anyway, or waits for a known reopen`, () => {
    const blocked = chat({ staged: true, editing: true, accountBlock: `plan` });
    expect([sends(blocked), sendAnyway(blocked), waitsForReopen(blocked, `edit`)]).toEqual([true, `plan`, false]);
    const waiting = chat({ ...spent, staged: true, editing: true });
    expect([sends(waiting), sendAnyway(waiting), waitsForReopen(waiting, `edit`)]).toEqual([true, undefined, true]);
    // A time of the reader's own outranks the reopen.
    expect(waitsForReopen({ ...waiting, later: true }, `edit`)).toBe(false);
    // An answer starts no turn on the account.
    expect(sendAnyway(chat({ staged: true, waitingOnYou: true, pendingAsk: true, accountBlock: `reconnect` }))).toBeUndefined();
    expect(sendAnyway(chat({ staged: true, answering: true, accountBlock: `reconnect` }))).toBeUndefined();
});

it(`lets a picked time book every press that starts or joins a turn, and none that settles one`, () => {
    const intents: readonly SendIntent[] = [`place`, `edit`, `plan`, `answer`, `later`, `scheduled`, `idle`, `parked`, `steer`, `queue`];
    expect(intents.filter((intent) => !bookable(intent))).toEqual([`place`, `plan`, `answer`]);
});

// Booking a Continue reaches no provider before its time, so no account reading holds it back.
it.each<[boolean, Partial<ComposerSituation>]>([
    [true, { ...stopped, accountBlock: `spent` }],
    [true, { ...stopped, ...spent }],
    [true, { pickUp: { ready: false } }],
    [false, { ...stopped, staged: true }],
    [false, { ...stopped, editing: true }],
    [false, { ...stopped, streaming: true }],
])(`books a stopped turn's Continue: %s for %o`, (books, state) => {
    expect(continueBookable(chat(state))).toBe(books);
});

// An empty press on a button reading as a time meant "Continue now", the opposite of its label, and on a spent account
// was refused before anything ran (2026-10-12).
it.each<[ReturnType<typeof reopenPressOf>, boolean, Partial<ComposerSituation>]>([
    [`book`, true, { ...spent, pickUp: { ready: true, atReopen: `book` } }],
    [`arm`, true, { ...spent, pickUp: { ready: true, atReopen: `arm` } }],
    [undefined, false, { ...spent, pickUp: { ready: true, atReopen: `armed` } }],
    [undefined, false, { ...spent, ...stopped }],
    [undefined, false, { ...spent, queued: 1, pickUp: { ready: true, atReopen: `book` } }],
])(`an empty scheduled press does %s at the reopen, never now`, (press, goes, state) => {
    expect([continueOffered(chat(state)), reopenPressOf(chat(state)), sends(chat(state))]).toEqual([false, press, goes]);
});

// Before the instant a spent allowance's press starts working, the strip has something to say and the press nothing to do.
it.each<[boolean, boolean, Partial<ComposerSituation>]>([
    [true, true, stopped],
    [true, true, { pickUp: { ready: true, atReopen: `book` } }],
    [true, false, { pickUp: { ready: false } }],
    [false, false, { ...stopped, staged: true }],
    [false, false, { ...stopped, queued: 1 }],
    [false, false, { ...stopped, pendingPlan: true }],
    [false, false, { ...stopped, connected: false }],
])(`shows the strip %s and offers its Continue %s for %o`, (visible, offered, state) => {
    expect([continueVisible(chat(state)), continueOffered(chat(state))]).toEqual([visible, offered]);
});

it(`counts what an edit drops besides the message itself`, () => {
    const rows = (editDropped: number): unknown => sendHintFor(`edit`, { provider: `Claude`, editDropped, reopens: `Sun 08:20` });
    expect(rows(1)).toMatchObject({ rows: [{ value: `Sun 08:20` }] });
    expect(rows(4)).toMatchObject({ rows: [{ value: `Sun 08:20` }, { value: 3 }] });
});
