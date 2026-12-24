import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { type ChatFacts, chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { NO_PRESS } from "@intentic/sandbox-contract/schemas/agent-press";
import type { AutoApproveMark } from "@intentic/sandbox-contract/schemas/auto-approve";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { computed, shallowRef } from "vue";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../agent-status/agentStatus-standing";
import { chatOf } from "../../agent-status/chatOf";
import type { PickUp } from "../endings/pickUp";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { runningTurn } from "../../../testing/runningTurn";

// A chat's live turn as the board's card says it (ConversationView.turnLive, ending, stop): a turn another window, a
// wake or the resume pass started is live here before this window attaches to it, and its Stop goes the board's way.
// Regression 2026-10-28 (snug-condor-4nbi): the card said running, the composer read idle, and a message went twice.

const stop = jest.fn<SandboxRpc["agent"]["stop"]>();
const chooseHandoff = jest.fn<SandboxRpc["agent"]["chooseHandoff"]>();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agent: { stop, chooseHandoff } }) }));

const { Conversation } = await import("../session/conversation");
const { conversationView } = await import("./useChat-view");
const { stopAgent } = await import("../../fleet/agentActions");
const { setAgents } = await import("../../fleet/useAgents-registry");
const { pickUpOfChat } = await import("../endings/pickUp");
const { turnDefaults } = await import("../run/turnDefaults");

type Card = AgentStanding & { readonly run?: string; readonly updatedAt?: number; readonly autoApprove?: AutoApproveMark };
const cardOf = (status: AgentStanding["status"], more: Partial<Card> = {}): Card => ({ status, attention: NO_ATTENTION, ...more });
// A card as a sandbox that states its chats sends it (AgentSummary.chat), by the contract's own rule.
const stating = (facts: ChatFacts, more: Partial<Card> = {}): Card => {
    const card = cardOf(facts.status, { chat: chatStateOf(facts), ...more });
    return facts.run === undefined ? card : { ...card, run: facts.run };
};

// A view over a fresh chat, its card whatever the case sets, and the board's Stop caught.
const viewOf = (initial?: Card) => {
    const chat = new Conversation(`c1`);
    const card = shallowRef<Card | undefined>(initial);
    const stopCard = jest.fn((_: InstanceType<typeof Conversation>) => Promise.resolve());
    const markCard = jest.fn();
    const view = conversationView(
        computed(() => chat),
        () => card.value,
        stopCard,
        markCard,
    );
    return { chat, card, stopCard, markCard, view };
};

afterEach(() => {
    stop.mockReset();
    chooseHandoff.mockReset();
    resetSandboxScope();
});

describe(`a turn the card says runs here`, () => {
    it(`is live before this window follows it, with nothing ended`, () => {
        const { view } = viewOf(cardOf(`running`, { run: `r-elsewhere` }));

        expect(view.streaming.value).toBe(false);
        expect(view.cardLive.value).toBe(true);
        expect(view.turnLive.value).toBe(true);
        expect(view.ending.value).toBeUndefined();
    });

    // A land is the board's in flight too, but no turn: words sent then start one of their own, and nothing is there to stop.
    it(`counts every standing whose turn words said now would join or wait behind, and nothing else`, () => {
        const { card, view } = viewOf();
        for (const status of [`running`, `awaiting`, `stopping`, `dismissing`, `resuming`] as const) {
            card.value = cardOf(status);
            expect(view.turnLive.value).toBe(true);
        }
        for (const status of [`idle`, `stopped`, `error`, `interrupted`, `ready`, `landing`, `landed`, `conflict`] as const) {
            card.value = cardOf(status);
            expect(view.turnLive.value).toBe(false);
        }
    });

    it(`shows a Stop made anywhere as the ending`, () => {
        const { card, view } = viewOf(cardOf(`running`, { run: `r-elsewhere` }));

        card.value = cardOf(`stopping`, { run: `r-elsewhere` });
        expect(view.ending.value).toBe(`stopping`);
        card.value = cardOf(`dismissing`, { run: `r-elsewhere` });
        expect(view.ending.value).toBe(`dismissing`);
    });

    // A resume is no run: the daemon holds the turn for its re-run with nothing running (conversation-status.ts), so a Stop
    // finds nothing to end (turn-doors.ts stopTurn answers `stopped: false`) and the board refuses one there ("picking
    // back up", laneDrop.ts). The words typed meanwhile still wait behind it (queue-waits.ts goesFirst), so it is live.
    it(`offers no Stop over a resume, which runs nothing a Stop could end, while its words still wait behind it`, () => {
        const { chat, stopCard, view } = viewOf(cardOf(`resuming`, { run: `r-before` }));
        const own = jest.spyOn(chat.turn, `stop`);

        expect(view.turnLive.value).toBe(true);
        expect(view.turnStoppable.value).toBe(false);
        view.stop();

        expect(stopCard).not.toHaveBeenCalled();
        expect(own).toHaveBeenCalledTimes(1);
        // Every other standing a turn runs in is stopped as the board stops it, one waiting on a person included.
        for (const status of [`running`, `awaiting`] as const) {
            expect([status, viewOf(cardOf(status, { run: `r-elsewhere` })).view.turnStoppable.value]).toEqual([status, true]);
        }
    });

    it(`is stopped the board's way, by the card's run, and never by this window's own path`, () => {
        const { chat, stopCard, view } = viewOf(cardOf(`running`, { run: `r-elsewhere` }));
        const own = jest.spyOn(chat.turn, `stop`);

        view.stop();

        expect(stopCard.mock.calls).toEqual([[chat]]);
        expect(own).not.toHaveBeenCalled();
    });
});

describe(`a turn this window follows`, () => {
    it(`reads as it always did when the card says nothing runs`, () => {
        const { chat, view } = viewOf(cardOf(`idle`));
        runningTurn(chat.turn);

        expect(view.cardLive.value).toBe(false);
        expect(view.turnLive.value).toBe(true);
        expect(view.ending.value).toBeUndefined();
    });

    it(`stops by its own path, whatever the card says`, () => {
        const { chat, stopCard, view } = viewOf(cardOf(`running`, { run: `run-1` }));
        const own = jest.spyOn(chat.turn, `stop`).mockReturnValue(undefined);
        runningTurn(chat.turn);

        view.stop();

        expect(own).toHaveBeenCalledTimes(1);
        expect(stopCard).not.toHaveBeenCalled();
    });

    // The roster settles a moment after the stream closes: a card still naming the run this window saw end is the roster
    // catching up, not a turn this window lost, so the composer does not flash Stop after every turn.
    it(`is over once its stream closes, while the card only repeats what it said of that run`, () => {
        const { chat, card, view } = viewOf(cardOf(`running`, { run: `run-1`, updatedAt: 5_000 }));
        runningTurn(chat.turn, 4_000, `run-1`);
        chat.turn.phase.value = { kind: `idle`, accepted: true };

        expect(view.turnLive.value).toBe(false);
        card.value = cardOf(`stopping`, { run: `run-1`, updatedAt: 5_000 });
        expect(view.ending.value).toBeUndefined();

        // The same run moving on (its stream lost, not ended) is the card's word again, as is a run of its own.
        card.value = cardOf(`running`, { run: `run-1`, updatedAt: 6_000 });
        expect(view.turnLive.value).toBe(true);
        card.value = cardOf(`running`, { run: `run-2`, updatedAt: 5_000 });
        expect(view.turnLive.value).toBe(true);
    });
});

describe(`a chat with no card`, () => {
    it(`reads only what its own window saw, an unregistered draft included`, () => {
        const { chat, view } = viewOf(undefined);
        expect(view.turnLive.value).toBe(false);
        expect(view.ending.value).toBeUndefined();

        runningTurn(chat.turn);
        expect(view.turnLive.value).toBe(true);
    });

    it(`stops by this window's own path, a view handed no fleet included`, () => {
        const chat = new Conversation(`c1`);
        const view = conversationView(computed(() => chat));
        const own = jest.spyOn(chat.turn, `stop`).mockReturnValue(undefined);

        view.stop();

        expect(own).toHaveBeenCalledTimes(1);
        expect(view.turnLive.value).toBe(false);
    });
});

// The pane's Stop is the board's own (agentActions.stopAgent): it names the run the card shows, so one landing after
// that turn ended cannot cancel whatever the conversation started next.
describe(`the board's Stop, from the chat`, () => {
    const running: AgentSummary = {
        id: `c1`,
        title: `Fix the parser`,
        provider: `claude`,
        harness: `native`,
        status: `running`,
        run: `r-elsewhere`,
        updatedAt: 2_000,
        attention: NO_ATTENTION,
    };

    it(`posts a stop naming the card's run when this window follows no stream of it`, async () => {
        stop.mockResolvedValue({ stopped: true });
        setAgents([running], 1);
        const chat = new Conversation(`c1`);
        const view = conversationView(
            computed(() => chat),
            () => running,
            (stopped) => stopAgent(stopped.conversationId, stopped.box.value),
        );

        view.stop();

        await new Promise((settle) => setTimeout(settle, 0));
        expect(stop.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, run: `r-elsewhere` }]);
    });
});

/* THE STRIP'S PICK-UP IS THE CARD'S (AgentSummary.chat), in every window: nothing this window saw of a turn's end is weighed
   against it, so no frame it happened to watch, or missed, moves the strip. Regressions: 2026-11-01 (true-pine-bgzz), the
   card in Finished while the composer still said "Limit reached, work kept"; a reloaded window with no strip at all. */
describe(`the strip's pick-up`, () => {
    const RESET = Math.floor(Date.now() / 1_000) + 3_600;
    const limit = { reason: `limit`, resetsAt: RESET, held: { ran: true } } as const satisfies TurnEnding;
    const offered = { continues: { id: `r1` } } as const;
    const held = stating({ status: `error`, ending: limit, ...offered });
    const recorded: PickUp = { reason: `outage` };

    // Every kind of card a pane can be handed: finished, one failed on something to repair, one per ending a press carries
    // on, one with a turn under way or coming back, a land, and one from a sandbox older than the statement.
    const CARDS: ReadonlyMap<string, Card> = new Map([
        [`finished`, stating({ status: `idle`, ...offered })],
        [`a failure to repair`, stating({ status: `error`, ...offered })],
        [`stopped`, stating({ status: `stopped`, ending: { reason: `stopped` }, ...offered })],
        [`limit, held`, held],
        [`limit, resting`, stating({ status: `error`, ending: limit, continues: { id: `r1`, restsUntil: Date.now() + 60_000 } })],
        [`refused words waiting first`, stating({ status: `error`, ending: { reason: `limit` } })],
        [`flagged`, stating({ status: `error`, ending: { reason: `flagged`, held: { ran: true } }, ...offered })],
        [`coming back from an outage`, stating({ status: `resuming`, ending: { reason: `outage`, scheduled: true }, ...offered })],
        [`renewing a sign-in`, stating({ status: `resuming` })],
        [`running elsewhere`, stating({ status: `running`, run: `r2`, ending: limit })],
        [`waiting on a person`, stating({ status: `awaiting`, run: `r2`, asks: `q1` })],
        [`ending`, stating({ status: `stopping`, run: `r2` })],
        [`landing over a stop`, { ...stating({ status: `stopped`, ending: { reason: `stopped` }, ...offered }), status: `landing` }],
        [`an older sandbox's stop`, cardOf(`stopped`, { press: { kind: `continue`, ending: { reason: `stopped` } } })],
        [`an older sandbox's nothing`, cardOf(`error`, { press: NO_PRESS })],
    ]);

    test(`is the card's word whatever this window read before, and nothing while this window follows a turn`, () => {
        for (const [name, card] of CARDS) {
            for (const own of [undefined, recorded]) {
                const { chat, view } = viewOf(card);
                chat.recordedEnding.value = own;
                expect([name, view.pickUp.value]).toEqual([name, pickUpOfChat(chatOf(card))]);
                // Never the two presses at once.
                expect([name, view.pickUp.value !== undefined && view.turnStoppable.value]).toEqual([name, false]);
                runningTurn(chat.turn);
                expect([name, view.pickUp.value]).toEqual([name, undefined]);
            }
        }
    });

    // An archived chat not loaded, one in another sandbox: no roster of this window lists it, and its record said.
    it(`is what the record said where no card says, a draft's included, until the next turn`, () => {
        for (const card of [undefined, cardOf(`draft`), cardOf(`resumed`)]) {
            const { chat, view } = viewOf(card);
            chat.recordedEnding.value = recorded;
            expect(view.pickUp.value).toEqual(recorded);
        }
    });

    it(`says the booking, the move and the rest the card states, as each moves`, () => {
        const booked = { ...limit, scheduled: true, nextAt: RESET + 30, held: { ran: true, moving: `acct-2` } } as const;
        const { card, view } = viewOf(stating({ status: `error`, ending: booked, next: { kind: `rerun`, at: (RESET + 30) * 1_000, onto: `acct-2` }, ...offered }));
        expect(view.pickUp.value).toEqual({ reason: `limit`, readyAt: RESET * 1_000, booked: true, nextAt: (RESET + 30) * 1_000, held: { ran: true, moving: `acct-2` } });

        card.value = stating({ status: `error`, ending: { reason: `limit`, held: { ran: false } }, continues: { id: `r1`, restsUntil: 9_000 } });
        expect(view.pickUp.value).toEqual({ reason: `limit`, held: { ran: false }, coolUntil: 9_000 });
    });

    // A press made on an older picture must start nothing, so it says which picture that was.
    it(`names the offer its press was made on, and none to a sandbox that names none`, async () => {
        const { chat, card, view } = viewOf(held);
        const pressed = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        const pickUp: PickUp = { reason: `limit`, readyAt: RESET * 1_000, held: { ran: true } };
        await view.continueTurn({ carry: true });

        card.value = cardOf(`error`, { press: { kind: `continue`, ending: limit } });
        await view.continueTurn();

        expect(pressed.mock.calls).toEqual([
            [{ carry: true }, { pickUp, offer: `r1` }],
            [{}, { pickUp, offer: undefined }],
        ]);
    });

    it(`sends the hand-off picked for the held turn`, async () => {
        chooseHandoff.mockResolvedValue({ ok: true });
        await expect(viewOf(held).view.chooseHandoff(`summary`)).resolves.toBe(true);
        expect(chooseHandoff.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, handoff: `summary` }]);
    });

    // The roster can settle before this window's stream closes: a card that has settled is the word at once, and re-timed
    // after it the strip follows. One still repeating the run that just ended says nothing yet.
    it(`waits for the card to catch up with a run this window saw end, and takes a settled one at once`, () => {
        const ended = (resetsAt: number): Card => ({ ...stating({ status: `error`, ending: { ...limit, resetsAt }, ...offered }), run: `run-1`, updatedAt: 5_000 });
        const { chat, card, view } = viewOf(stating({ status: `awaiting`, run: `run-1` }, { updatedAt: 5_000 }));
        runningTurn(chat.turn, 4_000, `run-1`);
        chat.turn.phase.value = { kind: `idle`, accepted: true };
        expect([view.pickUp.value, view.turnLive.value]).toEqual([undefined, false]);

        for (const resetsAt of [RESET, RESET + 1_800]) {
            card.value = ended(resetsAt);
            expect([view.pickUp.value?.readyAt, view.turnLive.value]).toEqual([resetsAt * 1_000, false]);
        }
    });
});

// With an agent on this computer, whether it asks is the conversation's own mark, and a pick moves it at once.
describe(`the mode picked for an agent on this computer`, () => {
    beforeEach(() => {
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: `notes`, path: `/home/me/notes` };
    });
    afterEach(() => {
        turnDefaults.computerMode.value = `default`;
        window.__INTENTIC_LOCAL__ = undefined;
    });

    // The board draws an unsent chat's card off its composer, with no mark: read as one on record, it put Auto straight back.
    it(`holds in a chat not sent yet, whose card says nothing of it`, () => {
        const { view, markCard } = viewOf(cardOf(`draft`));

        view.mode.value = `bypassPermissions`;
        expect(view.mode.value).toBe(`bypassPermissions`);
        expect(markCard).not.toHaveBeenCalled();
    });

    it(`marks a chat on record, and is what the next new chat starts on`, () => {
        const { view, markCard } = viewOf(cardOf(`running`));

        view.mode.value = `bypassPermissions`;
        expect(markCard).toHaveBeenCalledWith(`c1`, true);
        expect(turnDefaults.computerMode.value).toBe(`bypassPermissions`);
        // Plan asks for one plan, and leaves both alone.
        view.mode.value = `plan`;
        expect(markCard).toHaveBeenCalledTimes(1);
        expect(turnDefaults.computerMode.value).toBe(`bypassPermissions`);
    });
});
