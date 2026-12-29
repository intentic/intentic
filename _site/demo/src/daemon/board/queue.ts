import { RESET_GRACE_MS } from "@intentic/sandbox-contract/models/plan-pools";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { deriveTitle } from "@intentic/sandbox-contract/text/title";
import type { SandboxHandlerInput, SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { refuse } from "@intentic/contract-serve";
import { amendAgent, broadcastRoster, FEATURED_ID, patchAgent, roster } from "./roster";
import type { HomeSandbox } from "../../fixture/home/sandboxes";
import { callBack, startTurn, stopTurn } from "./turns";

// What waits for a conversation's next turn, as the daemon's queue holds it (conversation-queue.ts): messages booked to
// go by themselves, each at its own time or once another agent's work has landed, and the doors that send them sooner,
// re-time, reword or take them back. Kept on the card, as the daemon's roster carries it, so every surface reads one copy.
const NO_QUEUE: ConversationQueue = { items: [], revision: 0 };
type QueuedMessage = ConversationQueue[`items`][number];
type Hold = Pick<QueuedMessage, `until` | `after` | `reopenOf`>;
type Serving = NonNullable<QueuedMessage[`serves`]>;
const queueOf = (id: string): ConversationQueue => roster.agents.find((agent) => agent.id === id)?.queue ?? NO_QUEUE;
// What the bookings carry the card on by, as the daemon derives its `next` from them (conversation-next.ts): the soonest
// time, else the first land waited for.
const bookedNext = (queue: ConversationQueue): AgentSummary[`next`] => {
    const booked = queue.items.filter((item) => item.until !== undefined || item.after !== undefined);
    const instants = booked.flatMap((item) => (item.until === undefined ? [] : [item.until]));
    const after = booked.find((item) => item.after !== undefined)?.after;
    if (instants.length > 0) {
        return { kind: `send`, at: Math.min(...instants), count: booked.length };
    }
    return after === undefined ? undefined : { kind: `land`, after, count: booked.length };
};
// A held turn's own appointment at the reset, where its limit answer keeps one: what carries the card on while nothing is
// booked, a booked Continue taking its place (conversation-next.ts rerunOf).
export const rerunNext = ({ limitHeld, limitPolicy, limitResetsAt }: AgentSummary): AgentSummary[`next`] =>
    limitHeld === true && limitPolicy === `resend` && limitResetsAt !== undefined ? { kind: `rerun`, at: limitResetsAt * 1_000 } : undefined;
const writeQueue = (id: string, queue: ConversationQueue): ConversationQueue => {
    amendAgent(id, ({ queue: _old, next: _was, ...card }) => {
        const next = bookedNext(queue) ?? rerunNext(card);
        const kept = next === undefined ? card : { ...card, next };
        return queue.items.length === 0 && queue.revision === 0 ? kept : { ...kept, queue };
    });
    return queue;
};

// The queue's own fields as the daemon derives them from its messages: `scheduled` at the soonest booking (the earliest
// time, or the first agent waited for), for windows older than per-message bookings. Nothing here is held by a stop.
const queueFromMessages = (items: readonly QueuedMessage[], revision: number): ConversationQueue => {
    const instants = items.flatMap((item) => (item.until === undefined ? [] : [item.until]));
    if (instants.length > 0) {
        return { items: [...items], revision, paused: `scheduled`, until: Math.min(...instants) };
    }
    const after = items.find((item) => item.after !== undefined)?.after;
    return after === undefined ? { items: [...items], revision } : { items: [...items], revision, paused: `scheduled`, after };
};

// A message with this booking in place of the one it had; a new booking's reason replaces the old one's too.
const rebooked = (item: QueuedMessage, hold: Hold): QueuedMessage => {
    const { until: _until, after: _after, reopenOf: _reopenOf, ...rest } = item;
    return { ...rest, ...hold };
};

// Who a person's words go on, as their request names them (conversation-queue.ts servingOf): the card's own where the
// request names none.
const servingOf = (id: string, input: { readonly agent?: string | undefined; readonly harness?: Serving[`harness`] | undefined; readonly model?: string | undefined; readonly effort?: string | undefined; readonly account?: string | undefined }): Serving => {
    const card = roster.agents.find((agent) => agent.id === id);
    const serving: Serving = { agent: input.agent ?? card?.provider ?? `claude`, harness: input.harness ?? `native` };
    const model = input.model ?? card?.model;
    if (model !== undefined && model !== ``) {
        serving.model = model;
    }
    if (input.effort !== undefined) {
        serving.effort = input.effort;
    }
    const account = input.account ?? (serving.agent === card?.provider ? card.account : undefined);
    if (account !== undefined) {
        serving.account = account;
    }
    return serving;
};

// A waiting word's serving moved onto another, as the daemon moves it (conversation-queue.ts rerouted): a model and an
// effort left unnamed stay the word's own on the same provider, and mean nothing on another.
const servedOn = (serves: Serving, routing: Pick<Serving, `agent` | `harness`> & { readonly model?: string | undefined; readonly effort?: string | undefined; readonly account?: string | undefined }): Serving => {
    const own: Partial<Serving> = serves.agent === routing.agent ? serves : {};
    const moved: Serving = { agent: routing.agent, harness: routing.harness };
    const model = routing.model ?? own.model;
    const effort = routing.effort ?? own.effort;
    if (model !== undefined) {
        moved.model = model;
    }
    if (effort !== undefined) {
        moved.effort = effort;
    }
    if (routing.account !== undefined) {
        moved.account = routing.account;
    }
    return moved;
};

// The allowance an instant booked for a reopen waits out (booking-ask.ts): the account the words go on.
const reopenOfServing = (serving: Serving | undefined): QueuedMessage[`reopenOf`] =>
    serving === undefined ? undefined : serving.account === undefined ? { agent: serving.agent } : { agent: serving.agent, account: serving.account };

// A booking's hold, or nothing when what it would wait for has already come: a time past, or an agent with nothing
// running and nothing left to land (work-landed.ts, read here off its card).
const holdOf = (booking: { readonly sendAt?: number | undefined; readonly sendAtReopen?: true | undefined; readonly sendAfter?: string | undefined }): Hold | undefined => {
    if (booking.sendAfter !== undefined) {
        const awaited = roster.agents.find((agent) => agent.id === booking.sendAfter);
        const done =
            awaited === undefined || ((awaited.status === `landed` || awaited.status === `idle`) && (awaited.queue?.items.length ?? 0) === 0);
        return done ? undefined : { after: booking.sendAfter };
    }
    // A reopen is waited out with the grace after it, as the daemon waits it (booking-ask.ts).
    const at = booking.sendAt === undefined ? undefined : booking.sendAt + (booking.sendAtReopen === true ? RESET_GRACE_MS : 0);
    return at === undefined || at <= Date.now() ? undefined : { until: at };
};

// One timer per booked message: the daemon's resume pass, for a page that is open for minutes rather than days.
const bookingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const timerKey = (id: string, messageId: string): string => `${id} ${messageId}`;
const armBooking = (id: string, messageId: string, until: number | undefined): void => {
    const key = timerKey(id, messageId);
    clearTimeout(bookingTimers.get(key));
    bookingTimers.delete(key);
    if (until !== undefined) {
        bookingTimers.set(
            key,
            setTimeout(() => letGo(id, [messageId]), Math.min(Math.max(0, until - Date.now()), LONGEST_TIMER_MS)),
        );
    }
};

// The messages named (every one, when none are) go out as one turn, the words joined as the daemon joins them; every
// other keeps its own booking. The run it started, if anything went.
const letGo = (id: string, ids?: readonly string[]): string | undefined => {
    const queue = queueOf(id);
    const going = queue.items.filter((item) => ids === undefined || ids.includes(item.id));
    for (const item of going) {
        armBooking(id, item.id, undefined);
    }
    if (going.length === 0) {
        return undefined;
    }
    writeQueue(
        id,
        queueFromMessages(
            queue.items.filter((item) => !going.includes(item)),
            queue.revision + 1,
        ),
    );
    const words = going.filter((item) => item.continues !== true);
    const [first] = words;
    // The turn's row names the first of them, as the daemon's does, which is how a window knows the words arrived.
    return startTurn(first === undefined ? { conversationId: id, prompt: ``, continues: true } : { conversationId: id, prompt: words.map((item) => item.text).join(`\n\n`), messageId: first.id }).run;
};

// The card a booked first message opens, as the daemon's registry writes one before any turn runs: idle, on its own
// branch, titled after its words, with the landing answer it opened with and the machine it was placed on.
const bookedCard = (input: SandboxHandlerInput<`agent`, `run`>, id: string, now: number): AgentSummary => {
    const card: AgentSummary = {
        id,
        title: deriveTitle(input.prompt),
        status: `idle`,
        provider: input.agent ?? `claude`,
        harness: input.harness ?? `native`,
        updatedAt: now,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    };
    if (input.model !== undefined) {
        card.model = input.model;
    }
    if (input.isolated === true) {
        card.branch = `agent/${id}`;
    }
    if (input.conversationAutoLand !== undefined) {
        card.autoLand = input.conversationAutoLand;
    }
    if (input.placement?.kind === `runner`) {
        card.runner = input.placement.id;
    }
    return card;
};

// A message booked for later: it joins the queue on its own booking, every other keeping its own, opening the
// conversation's card when this is its first message. Nothing starts.
const book = (input: SandboxHandlerInput<`agent`, `run`>, id: string, hold: Hold) => {
    const now = Date.now();
    if (!roster.agents.some((agent) => agent.id === id)) {
        roster.agents = [bookedCard(input, id, now), ...roster.agents];
    }
    const queue = queueOf(id);
    const serves = servingOf(id, input);
    const item: QueuedMessage = {
        id: input.messageId ?? crypto.randomUUID(),
        text: input.prompt,
        voice: `person`,
        queuedAt: now,
        revision: queue.revision + 1,
        serves,
        ...hold,
    };
    if (input.sendAtReopen === true && hold.until !== undefined) {
        item.reopenOf = reopenOfServing(serves);
    }
    writeQueue(id, queueFromMessages([...queue.items, item], item.revision));
    armBooking(id, item.id, hold.until);
    return { delivered: `queued` as const };
};

// `sandbox` is the one asked (fixture/home/sandboxes.ts): a home conversation's turn is that sandbox's alone.
export const sayOrBook = (input: SandboxHandlerInput<`agent`, `run`>, sandbox: HomeSandbox = `shop`): { delivered: `started`; run: string } | { delivered: `queued` } => {
    const id = input.conversationId ?? FEATURED_ID;
    const hold = holdOf(input);
    if (hold !== undefined) {
        return book(input, id, hold);
    }
    // A conversation's first message opens its card, as the daemon's registry does: without this a fresh board (mode.ts
    // `freshEdition`) could never show its first agent arriving.
    if (!roster.agents.some((agent) => agent.id === id)) {
        roster.agents = [bookedCard(input, id, Date.now()), ...roster.agents];
    }
    return startTurn({ ...input, conversationId: id }, sandbox);
};

// A conversation that exists only for the message just taken back: no turn ran in it, no session, nothing else waits, and
// no booking elsewhere waits on its land. Forgotten here, as the daemon forgets its entry.
const unopened = (id: string, left: ConversationQueue): boolean => {
    const card = roster.agents.find((agent) => agent.id === id);
    if (
        card === undefined ||
        left.items.length > 0 ||
        (card.turns ?? 0) > 0 ||
        card.sessionId !== undefined ||
        roster.agents.some((agent) => (agent.queue?.items ?? []).some((waiting) => waiting.after === id))
    ) {
        return false;
    }
    roster.agents = roster.agents.filter((agent) => agent.id !== id);
    broadcastRoster();
    return true;
};

// A Continue booked for later (conversation-queue.ts continueLater): no words, drawn as scheduled, carrying the
// conversation on from where its last turn stopped when it goes. Refused for a conversation the sandbox does not hold,
// and for one waited on that cannot land.
const queueContinue = ({ conversationId, sendAt, sendAfter, sendAtReopen, routing, messageId }: SandboxHandlerInput<`agent`, `queueContinue`>): ConversationQueue => {
    if (!roster.agents.some((agent) => agent.id === conversationId)) {
        return refuse(`No such conversation.`, 404);
    }
    if (sendAfter !== undefined && !roster.agents.some((agent) => agent.id === sendAfter)) {
        return refuse(`The conversation named to wait for has nothing that could land.`, 400);
    }
    const queue = queueOf(conversationId);
    // The same press sent twice books it once.
    if (messageId !== undefined && queue.items.some((item) => item.id === messageId)) {
        return queue;
    }
    const hold = holdOf({ sendAt, sendAtReopen, sendAfter });
    const serves = servingOf(conversationId, routing ?? {});
    const item: QueuedMessage = {
        id: messageId ?? crypto.randomUUID(),
        text: ``,
        voice: `person`,
        queuedAt: Date.now(),
        revision: queue.revision + 1,
        serves,
        continues: true,
        ...hold,
    };
    if (sendAtReopen === true && hold?.until !== undefined) {
        item.reopenOf = reopenOfServing(serves);
    }
    const booked = writeQueue(conversationId, queueFromMessages([...queue.items, item], item.revision));
    if (hold === undefined) {
        letGo(conversationId, [item.id]);
        return queueOf(conversationId);
    }
    armBooking(conversationId, item.id, hold.until);
    return booked;
};

// A stop: one that comes before anything of the turn was sent calls it back whole, its words at the head of the queue
// again, held (turn-doors.ts stopTurn).
export const stopOrCallBack = (input: SandboxHandlerInput<`agent`, `stop`>, sandbox: HomeSandbox = `shop`): SandboxHandlerOutput<`agent`, `stop`> => {
    const { conversationId } = input;
    const back = callBack(conversationId, sandbox);
    if (back === undefined) {
        return stopTurn(input, sandbox);
    }
    const queue = queueOf(conversationId);
    const item: QueuedMessage = { ...back, voice: `person`, queuedAt: Date.now(), revision: queue.revision + 1, serves: servingOf(conversationId, {}) };
    return { stopped: true, unsent: { messages: [item.id], queue: writeQueue(conversationId, { ...queueFromMessages([item, ...queue.items], item.revision), paused: `stopped` }) } };
};

// A turn moved to another pick before anything of it was sent; refused once it has left, or for a run no longer live. The
// pick is on the card for the turn to spend, so one called back after the move leaves it standing.
export const rerouteTurn = ({ conversationId, run, routing }: SandboxHandlerInput<`agent`, `rerouteTurn`>, sandbox: HomeSandbox = `shop`): SandboxHandlerOutput<`agent`, `rerouteTurn`> => {
    const back = callBack(conversationId, sandbox, run) ?? refuse(`That turn has already been sent.`, 409);
    const { agent, harness, model, effort, account } = routing;
    patchAgent(conversationId, { picked: { agent, harness, model, effort, account } });
    return { run: startTurn({ agent, harness, model, effort, account, conversationId, prompt: back.text, messageId: back.id }, sandbox).run };
};

// The queue's four doors, each refused as the daemon refuses it: nothing waiting, a message named that has gone, or one
// changed since it was read. Re-timing and letting go act on the messages named, or on every one when none are.
export const queueDoors = {
    queueContinue,
    queueSchedule: ({ conversationId, sendAt, sendAfter, sendAtReopen, ids }: SandboxHandlerInput<`agent`, `queueSchedule`>): ConversationQueue => {
        const queue = queueOf(conversationId);
        if (queue.items.length === 0 || (ids ?? []).some((id) => !queue.items.some((item) => item.id === id))) {
            return refuse(`Nothing you named waits in that conversation's queue to schedule.`, 404);
        }
        const hold = holdOf({ sendAt, sendAtReopen, sendAfter });
        if (hold === undefined) {
            letGo(conversationId, ids);
            return queueOf(conversationId);
        }
        const named = (item: QueuedMessage): boolean => ids === undefined || ids.includes(item.id);
        for (const item of queue.items.filter(named)) {
            armBooking(conversationId, item.id, hold.until);
        }
        // A reopen is waited out where the words go: the newest person's among them.
        const reopenOf = sendAtReopen === true && hold.until !== undefined ? reopenOfServing(queue.items.filter(named).findLast((item) => item.voice === `person`)?.serves) : undefined;
        const booked: Hold = reopenOf === undefined ? hold : { ...hold, reopenOf };
        return writeQueue(
            conversationId,
            queueFromMessages(
                queue.items.map((item) => (named(item) ? rebooked(item, booked) : item)),
                queue.revision + 1,
            ),
        );
    },
    // A person's waiting words pointed at another pick, letting nothing go (conversation-queue.ts rerouted): a model or
    // effort left out keeps each one's own, an account left out goes on the conversation's own.
    queueReroute: ({ conversationId, routing, ids }: SandboxHandlerInput<`agent`, `queueReroute`>): ConversationQueue => {
        const queue = queueOf(conversationId);
        if (queue.items.length === 0) {
            return refuse(`Nothing waits in that conversation's queue to move.`, 404);
        }
        const next = queue.revision + 1;
        const moved = (item: QueuedMessage): QueuedMessage => {
            if (item.voice !== `person` || item.serves === undefined || (ids !== undefined && !ids.includes(item.id))) {
                return item;
            }
            return { ...item, serves: servedOn(item.serves, routing), revision: next };
        };
        return writeQueue(conversationId, { ...queue, items: queue.items.map(moved), revision: next });
    },
    queueResume: ({ conversationId, ids }: SandboxHandlerInput<`agent`, `queueResume`>): SandboxHandlerOutput<`agent`, `queueResume`> => {
        const run = letGo(conversationId, ids);
        const answer: SandboxHandlerOutput<`agent`, `queueResume`> = { queue: queueOf(conversationId) };
        if (run !== undefined) {
            answer.run = run;
        }
        return answer;
    },
    // Taking back the message that opened its conversation, with nothing else in it since, takes the conversation too,
    // as the daemon's turn-admission does (`unopened`): its card leaves the board and the answer says so.
    queueRemove: ({ conversationId, id, revision }: SandboxHandlerInput<`agent`, `queueRemove`>): SandboxHandlerOutput<`agent`, `queueRemove`> => {
        const queue = queueOf(conversationId);
        const item = queue.items.find((waiting) => waiting.id === id) ?? refuse(`That message is no longer waiting.`, 404);
        if (item.revision !== revision) {
            return refuse(`That message was changed since you read it.`, 412);
        }
        armBooking(conversationId, id, undefined);
        const left = writeQueue(
            conversationId,
            queueFromMessages(
                queue.items.filter((waiting) => waiting !== item),
                queue.revision + 1,
            ),
        );
        return unopened(conversationId, left) ? { ...left, unopened: true } : left;
    },
    queueEdit: ({ conversationId, id, revision, text }: SandboxHandlerInput<`agent`, `queueEdit`>): ConversationQueue => {
        const queue = queueOf(conversationId);
        const item = queue.items.find((waiting) => waiting.id === id) ?? refuse(`That message is no longer waiting.`, 404);
        if (item.revision !== revision) {
            return refuse(`That message was changed since you read it.`, 412);
        }
        const next = queue.revision + 1;
        return writeQueue(conversationId, {
            ...queue,
            items: queue.items.map((waiting) => (waiting === item ? { ...waiting, text, revision: next } : waiting)),
            revision: next,
        });
    },
};

// A conversation moved to another of its provider's accounts (switch-account.ts): its card runs there from now on, and
// so does every person's word waiting in its queue, held or booked, each keeping its own model (queue-rerouted).
export const switchAccount = ({ conversationId, account }: SandboxHandlerInput<`agent`, `switchAccount`>): SandboxHandlerOutput<`agent`, `switchAccount`> => {
    if (!roster.agents.some((agent) => agent.id === conversationId)) {
        return refuse(`No such conversation to move.`, 404);
    }
    amendAgent(conversationId, (card) => ({ ...card, account }));
    const queue = queueOf(conversationId);
    if (queue.items.some((item) => item.voice === `person` && item.serves !== undefined && item.serves.account !== account)) {
        const next = queue.revision + 1;
        const moved = (item: QueuedMessage): QueuedMessage =>
            item.voice === `person` && item.serves !== undefined ? { ...item, serves: { ...item.serves, account }, revision: next } : item;
        writeQueue(conversationId, { ...queue, items: queue.items.map(moved), revision: next });
    }
    return {};
};

// What a person picked for the conversation's next turn (switch-account.ts pickServing): taken whatever the conversation is
// doing, it stands on the card until a turn begins (turns.ts startTurn). An account of the provider the card runs on moves
// a card at rest there at once, and every person's word waiting in its queue goes on the pick.
export const pick = ({ conversationId, ...picked }: SandboxHandlerInput<`agent`, `pick`>): SandboxHandlerOutput<`agent`, `pick`> => {
    const held = roster.agents.find((agent) => agent.id === conversationId) ?? refuse(`No such conversation.`, 404);
    const moves = held.status !== `running` && picked.account !== undefined && picked.agent === held.provider;
    amendAgent(conversationId, (card) => (moves ? { ...card, picked, account: picked.account } : { ...card, picked }));
    const queue = queueOf(conversationId);
    if (queue.items.some((item) => item.voice === `person` && item.serves !== undefined)) {
        const next = queue.revision + 1;
        const moved = (item: QueuedMessage): QueuedMessage =>
            item.voice === `person` && item.serves !== undefined ? { ...item, serves: servedOn(item.serves, picked), revision: next } : item;
        writeQueue(conversationId, { ...queue, items: queue.items.map(moved), revision: next });
    }
    return { picked };
};

// What waited on an agent's land goes once that land is in: the messages booked for it, and no other.
export const releaseAfter = (landed: string): void => {
    for (const agent of roster.agents) {
        const ids = (agent.queue?.items ?? []).filter((item) => item.after === landed).map((item) => item.id);
        if (ids.length > 0) {
            letGo(agent.id, ids);
        }
    }
};
