// The way back from a turn that stopped, through the real strip and composer: which press goes through which door of the
// turn, and what one question's answer writes. Which press an ending gets is pressWay.test.ts's, its words pickUp.test.ts's.
import { button, card, mountPanel, newChat, paneText, pressKey, setBreakPolicy, settle, useMountedPanel } from "../../../testing/mountedChatPanel";
import { ref } from "vue";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import { bookedClock } from "../../../models/conversations/drafts/sendLater";
import type { PickUp, PressedOn } from "../../../models/conversations/endings/pickUp";
import { useChat } from "../../../models/conversations/run/useChat";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { providerAccounts, providerRefusals, setAccountUsage } from "../../../models/providers/providerAccounts";
import * as useSandboxSettingsOriginal from "../../../models/sandbox/useSandboxSettings";
import { forgetOperations } from "../../../workbench/operations/operations";
import * as limitResetOriginal from "../session/limitReset";

const sandboxSettings = ref<Record<string, unknown>>({});
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    ...useSandboxSettingsOriginal,
    useSandboxSettings: () => ({ settings: sandboxSettings, patch: jest.fn() }),
}));
// Whether a reset is offered is the provider's judgement (limitReset.test.ts); here, what the strip does with it.
const resetOffer = ref<unknown>();
const claimReset = jest.fn<(account: string) => Promise<unknown>>();
jest.doMock(`../session/limitReset`, () => ({
    ...limitResetOriginal,
    askLimitReset: jest.fn().mockResolvedValue(undefined),
    limitResetFor: () => resetOffer.value,
    claimLimitReset: claimReset,
}));

useMountedPanel();

const HOUR = 3_600_000;
// An instant this many milliseconds from now, as the sandbox states one (epoch seconds).
const inSeconds = (ms: number): number => Math.round((Date.now() + ms) / 1_000);
const claudeAre = (...accounts: Partial<OauthAccount>[]): void => {
    providerAccounts.value = {
        ...providerAccounts.value,
        claude: accounts.map((account, at) => ({ id: `acc-${at + 1}`, label: `Claude`, connectedAt: 1, ...account })),
    };
};
const spentAccount = (resetsAt?: number): void => {
    claudeAre({});
    providerRefusals.value = {
        claude: [
            { at: Date.now(), kind: `limit`, message: `usage limit reached`, account: `acc-1`, ...(resetsAt === undefined ? {} : { resetsAt }) },
        ],
    };
};
// Accounts used this much, in percent: the first stopped the turn, the next one with room is where it may move.
const accountsAt = (...used: number[]): void => {
    claudeAre(...used.map((_, at) => ({ email: `${[`first`, `second`, `third`][at]}@b.c` })));
    used.forEach((utilization, at) =>
        setAccountUsage(`claude`, `acc-${at + 1}`, {
            groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization, gates: `all` }] }],
            measuredAt: Date.now(),
        }),
    );
};

// The card says how the last turn ended and that the sandbox takes a Continue for it, `r1` (AgentSummary.chat).
const cardIs = (over: Partial<FleetAgent>): void => {
    card.value = {
        id: useChat().active.value.conversationId,
        status: `error`,
        title: `Clean up`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1,
        attention: NO_ATTENTION,
        open: true,
        unread: false,
        unsent: false,
        ...over,
    };
};
const ended = (ending: TurnEnding, over: Partial<FleetAgent> = {}): void =>
    cardIs({ chat: chatStateOf({ status: `error`, ending, continues: { id: `r1` } }), ...over });

/** A chat whose last turn ended so, its doors caught, and the panel mounted over it. */
const stoppedOn = async (ending: TurnEnding, over: Partial<FleetAgent> = {}) => {
    const conversation = useChat().active.value;
    conversation.transcript.restoreMessages([{ role: `user`, text: `clean the sandbox` }]);
    ended(ending, over);
    const doors = {
        say: jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined),
        continueTurn: jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined),
        scheduleContinue: jest.spyOn(conversation.turn, `scheduleContinue`).mockResolvedValue(true),
    };
    await mountPanel();
    /** The doors gone through so far. */
    const went = (): string[] =>
        Object.entries(doors)
            .filter(([, door]) => door.mock.calls.length > 0)
            .map(([name]) => name);
    return { conversation, ...doors, went };
};
const STOPPED = { reason: `stopped`, held: { ran: true } } as const satisfies TurnEnding;
const LIMIT = { reason: `limit`, resetsAt: inSeconds(HOUR), held: { ran: false } } as const satisfies TurnEnding;
// A chat held on its first account's spent allowance.
const heldOnFirst = (held: PickUp[`held`] = { ran: false }) => {
    useChat().active.value.selection.apply({ kind: `set`, picks: { account: `acc-1` } });
    return stoppedOn({ reason: `limit`, resetsAt: inSeconds(HOUR), held: held! });
};
// What a press there was made on: how the card says it ended, and the offer it names back.
const pressedOn = (held: PickUp[`held`]): PressedOn => ({ pickUp: expect.objectContaining({ reason: `limit`, held }), offer: `r1` });

const press = async (label: string): Promise<void> => {
    button(label)!.click();
    await settle();
};
// The one question's answers, as the segmented control draws them: one selected at a time.
const pills = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>(`.chat-pane [aria-label="What happens next"] button[role="tab"]`),
];
const answers = (): (string | undefined)[] => pills().map((pill) => pill.textContent?.trim());
const armed = (): string | undefined =>
    pills()
        .find((pill) => pill.getAttribute(`aria-selected`) === `true`)
        ?.textContent?.trim();
// The caret holding the press's variants; jsdom's empty rects read as an anchor that is gone, so it is given a box.
const ways = (): HTMLButtonElement | null => document.querySelector(`button[aria-label="Other ways on"]`);
const openWays = async (): Promise<void> => {
    ways()!.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 160, 24);
    ways()!.click();
    await settle();
};

beforeEach(() => {
    resetOffer.value = undefined;
    claimReset.mockReset();
    sandboxSettings.value = {};
    setBreakPolicy.mockReset();
    // The real writer's optimistic echo into the roster; without it the control would snap back to the old answer.
    setBreakPolicy.mockImplementation(async (_id, ending, policy) => {
        card.value = { ...card.value!, [`${ending === `stopped` ? `stop` : ending}Policy`]: policy ?? undefined };
    });
});
afterEach(() => {
    providerRefusals.value = {};
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
    // A reset claim's answer is the account's, kept beyond the strip that pressed it.
    forgetOperations();
});

it(`carries a stopped turn on from its button or Enter on the empty box, saying nothing, one press at a time`, async () => {
    const { conversation, continueTurn, went } = await stoppedOn({ reason: `stopped` });
    conversation.turn.continuing.value = true;
    await settle();
    await press(`Continue`);
    await pressKey(`Enter`);
    expect(went()).toEqual([]);

    conversation.turn.continuing.value = false;
    await settle();
    await press(`Continue`);
    await pressKey(`Enter`);
    expect(continueTurn).toHaveBeenCalledTimes(2);
    expect(went()).toEqual([`continueTurn`]);
});

it(`stands down for the reader's own words, which Enter then sends`, async () => {
    const { conversation, say, went } = await stoppedOn({ reason: `stopped` });
    conversation.draft.value = `run the tests first`;
    await settle();
    expect(button(`Continue`)).toBeUndefined();
    await pressKey(`Enter`);
    expect(went()).toEqual([`say`]);
    expect(say).toHaveBeenCalledWith(`run the tests first`, [], undefined);
});

// One answer is selected at all times, so no state of this card can promise two automations over the same wall.
describe(`the one question an ending asks`, () => {
    it(`arms the answer for this conversation alone, and holds no copy of the sandbox's own`, async () => {
        const { conversation } = await stoppedOn(STOPPED);
        expect([answers(), armed()]).toEqual([[`Wait for me`, `Keep trying`], `Wait for me`]);
        await press(`Keep trying`);
        expect(setBreakPolicy).toHaveBeenLastCalledWith(conversation.conversationId, `stopped`, `retry`);
        expect(armed()).toBe(`Keep trying`);
        await press(`Wait for me`);
        expect(setBreakPolicy).toHaveBeenLastCalledWith(conversation.conversationId, `stopped`, null);
    });

    // The snap back alone is easy to miss: the reader would walk away believing it armed.
    it(`keeps the old answer when the write is refused, and says why`, async () => {
        setBreakPolicy.mockRejectedValue(new Error(`The conversation record is read-only.`));
        await stoppedOn(STOPPED);
        await press(`Keep trying`);
        expect(armed()).toBe(`Wait for me`);
        expect(paneText()).toContain(`The conversation record is read-only.`);
    });

    // The stop's answers set a ladder a memory kill never climbs, so "Keep trying" moved a pill and brought nothing back
    // (2026-11-05).
    it(`asks a stop memory killed the memory kill's question, and writes its answer there`, async () => {
        const { conversation } = await stoppedOn({ reason: `stopped`, held: { ran: true, memoryKill: true } });
        expect([answers(), armed()]).toEqual([[`Wait for me`, `Resume when memory frees`], `Resume when memory frees`]);
        await press(`Wait for me`);
        expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `memoryKill`, `wait`);
        expect(armed()).toBe(`Wait for me`);
    });

    // No answer would ever send it: it reached its own ceiling, ended incomplete, or was itself what memory killed.
    it.each([
        { ran: true, pressOnly: true },
        { ran: true, pressOnly: true, memoryKill: true },
    ] as const)(`asks nothing of a turn held for a press alone: %o`, async (held) => {
        const { went } = await stoppedOn({ reason: `stopped`, held });
        expect(pills()).toEqual([]);
        await press(`Continue`);
        expect(went()).toEqual([`continueTurn`]);
    });
});

// 2026-10-12: Continue and Keep trying were offered on a spent account, both refused before anything ran, beside a greyed
// 02:00 press. A Continue is booked, never the word "Continue" as the reader's message (2026-10-17).
describe(`a stopped turn on an account spent until a named reopen`, () => {
    // The composer's time-labelled button; the strip drew the same press a second time above it (2026-12-25).
    const atReopen = (): HTMLButtonElement[] =>
        [...document.querySelectorAll<HTMLButtonElement>(`.chat-pane button`)].filter((each) =>
            (each.getAttribute(`aria-label`) ?? each.textContent?.trim() ?? ``).startsWith(`Continue at`),
        );
    it.each([
        [
            `the composer's button`,
            async () => {
                atReopen()[0]!.click();
                await settle();
            },
        ],
        [`Enter`, () => pressKey(`Enter`)],
    ])(`continues at the reopen from %s, offered once, with no ladder and one quiet press to try now`, async (_name, act) => {
        const resetsAt = inSeconds(6 * HOUR);
        spentAccount(resetsAt);
        const { conversation, scheduleContinue, went } = await stoppedOn(STOPPED);
        expect(pills()).toEqual([]);
        expect(atReopen().map((each) => each.type)).toEqual([`submit`]);
        await act();
        expect(went()).toEqual([`scheduleContinue`]);
        expect(scheduleContinue.mock.calls).toEqual([[{ sendAt: resetsAt * 1_000, sendAtReopen: true }]]);
        expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `limit`, `resend`);
        await press(`Try now`);
        expect(went()).toEqual([`continueTurn`, `scheduleContinue`]);
    });

    it(`asks a held limit turn its own question, and lets Enter set its resend`, async () => {
        spentAccount(inSeconds(6 * HOUR));
        const { conversation, went } = await stoppedOn({ ...LIMIT, resetsAt: inSeconds(6 * HOUR) });
        expect(answers()).toEqual([`Wait for me`, `Send again at reset`]);
        await pressKey(`Enter`);
        expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `limit`, `resend`);
        expect([armed(), went()]).toEqual([`Send again at reset`, []]);
    });
});

// 2026-12-27, hen-duub: the turn went at the reset, said so in three places, and none of them changed it. The composer's
// time was a dead button, and an hour picked beside it was booked behind the reset, which went first and dropped it.
describe(`when a held limit turn goes again`, () => {
    const resetsAt = inSeconds(6 * HOUR);
    const later = Date.now() + 9 * HOUR;
    const booked = (until: number, reopenOf?: { agent: `claude` }): ConversationQueue => ({
        items: [{ id: `c-1`, text: ``, voice: `person`, queuedAt: 1, revision: 1, continues: true, until, ...(reopenOf === undefined ? {} : { reopenOf }) }],
        revision: 1,
        paused: `scheduled`,
        until,
    });
    const held = async (queue?: ConversationQueue) => {
        spentAccount(resetsAt);
        const { conversation, ...doors } = await stoppedOn({ ...LIMIT, resetsAt }, { limitPolicy: `resend` });
        conversation.queue.hear(queue);
        await settle();
        const moved = {
            reschedule: jest.spyOn(conversation.turn, `reschedule`).mockResolvedValue(true),
            unqueue: jest.spyOn(conversation.turn.back, `unqueue`).mockResolvedValue(true),
        };
        return { conversation, ...doors, ...moved };
    };
    const sendAgain = (): HTMLButtonElement => pills().find((pill) => pill.textContent?.includes(`Send again`))!;
    const composerTime = (): HTMLButtonElement | null => document.querySelector(`button[aria-label^="Change when it sends: "]`);
    const open = async (door: HTMLButtonElement): Promise<void> => {
        door.getBoundingClientRect = () => new DOMRect(0, 0, 160, 24);
        door.click();
        await settle();
    };
    const resetRow = (): HTMLButtonElement | null => document.querySelector(`[data-later-reset]`);
    // The second hour offered: in the last minute before an hour the first one is the reset's own send time, and picks the reset.
    const hour = (): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>(`[role="group"]:not([aria-label="Reset"]) > button.ui-row-select`)][1]!;

    it.each([
        [`the picked "Send again"`, sendAgain],
        [`the composer's time`, () => composerTime()!],
    ])(`is changed from %s: the reset, or an hour after it`, async (_name, door) => {
        const { scheduleContinue, went } = await held();
        await open(door());
        expect(resetRow()?.getAttribute(`aria-pressed`)).toBe(`true`);
        hour().click();
        await settle();
        const [booking] = scheduleContinue.mock.calls[0]!;
        expect(booking.sendAt).toBeGreaterThan(resetsAt * 1_000);
        expect([booking.sendAtReopen, went(), resetRow()]).toEqual([undefined, [`scheduleContinue`], null]);
    });

    it(`stays on the card once given a time, said nowhere else, and is re-timed there`, async () => {
        const { reschedule, went } = await held(booked(later));
        expect(answers()).toEqual([`Wait for me`, `Send again at ${bookedClock(later, Date.now())}`]);
        expect(composerTime()?.textContent?.trim()).toBe(bookedClock(later, Date.now()));
        expect(paneText()).not.toContain(`Take back`);
        await pressKey(`Enter`);
        expect(went()).toEqual([]);
        await open(sendAgain());
        hour().click();
        await settle();
        expect(reschedule.mock.calls).toEqual([[{ sendAt: expect.any(Number) }, [`c-1`]]]);
    });

    it.each([
        [
            `the reset picked again`,
            async () => {
                await open(sendAgain());
                resetRow()!.click();
                await settle();
            },
        ],
        [`"Wait for me"`, () => press(`Wait for me`)],
    ])(`gives the time back on %s`, async (_name, act) => {
        const { unqueue, went } = await held(booked(later));
        await act();
        expect(unqueue.mock.calls.map(([message]) => message.id)).toEqual([`c-1`]);
        expect(went()).toEqual([]);
    });

    it(`reads a Continue booked for the reopen as the reset itself`, async () => {
        await held(booked(resetsAt * 1_000, { agent: `claude` }));
        expect(answers()).toEqual([`Wait for me`, `Send again at reset`]);
    });

    // Words of the reader's own waiting too stand at the transcript's foot with their time, the Continue beside them.
    it(`leaves the time to the transcript's foot while the reader's own words wait too`, async () => {
        const queue = booked(later);
        await held({ ...queue, items: [...queue.items, { id: `m-1`, text: `and the docs`, voice: `person`, queuedAt: 2, revision: 1, until: later }] });
        expect(answers()).toEqual([]);
        expect(paneText()).toContain(`Take back`);
    });

    it(`keeps the plain countdown on a sandbox that books no Continue`, async () => {
        setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.queueContinue`));
        await held();
        expect([composerTime(), sendAgain().getAttribute(`aria-haspopup`)]).toEqual([null, null]);
    });
});

// Something in the way with no reopen to wait for: a reading lags the provider and a refused try costs nothing, so the
// strip's press goes, while the bare Enter keeps its stricter offer.
it.each<[string, () => void, TurnEnding]>([
    [`spent with no reset`, spentAccount, { reason: `limit`, held: { ran: true } }],
    [`spent with no reset, the turn not held`, spentAccount, { reason: `limit` }],
    [`spent with no reset, a stopped turn`, spentAccount, STOPPED],
    [`signed out`, () => claudeAre({ needsReauth: true }), STOPPED],
    [`an unheld allowance before its reset`, () => undefined, { reason: `limit`, resetsAt: inSeconds(HOUR) }],
])(`tries the account now, only from the strip: %s`, async (_name, reading, ending) => {
    reading();
    const { went } = await stoppedOn(ending);
    expect(button(`Continue`)).toBeUndefined();
    await pressKey(`Enter`);
    expect(went()).toEqual([]);
    await press(`Try now`);
    expect(went()).toEqual([`continueTurn`]);
});

it(`rests after a refusal where nothing ran, since pressing again is refused the same way`, async () => {
    spentAccount();
    await stoppedOn(LIMIT, {
        chat: chatStateOf({
            status: `error`,
            ending: { reason: `limit`, held: { ran: false } },
            continues: { id: `r1`, restsUntil: Date.now() + 60_000 },
        }),
    });
    expect(button(`Try now`)?.disabled).toBe(true);
});

describe(`a held turn with another account that has room`, () => {
    it(`continues there in one daemon command when the conversation is the daemon's`, async () => {
        accountsAt(100, 10);
        const { conversation, went } = await heldOnFirst();
        conversation.registered.value = true;
        const moved = jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(true);
        await openWays();
        await press(`Continue on`);
        expect(moved.mock.calls).toEqual([[pressedOn({ ran: false }), `acc-2`, false, undefined]]);
        expect(went()).toEqual([]);
    });

    // Keeping the session re-reads the whole context on the new account's allowance; a fresh one pays only the hand-off.
    it(`offers a session worth carrying both ways, and carries it on request`, async () => {
        accountsAt(100, 10);
        const { continueTurn } = await heldOnFirst({ ran: true, contextTokens: 85_000, handoffTokens: 6_000 });
        await openWays();
        expect(button(`Continue on second, in a fresh session`)?.textContent).toContain(`6K`);
        const carry = button(`Continue on second, keeping`)!;
        expect(carry.textContent).toContain(`85K`);
        carry.click();
        await settle();
        expect(continueTurn).toHaveBeenCalledWith({ carry: true }, pressedOn(expect.objectContaining({ ran: true })), `acc-2`);
    });

    // 2026-12-17: a turn held on Gemini, the composer moved to Claude, was re-run on Gemini with the Claude account pinned.
    it(`moves a turn held on another provider by a press naming the pick, and offers no carried session`, async () => {
        accountsAt(100, 10);
        const { conversation, continueTurn } = await heldOnFirst({ ran: true });
        conversation.registered.value = true;
        conversation.session.value = { id: `s-g`, provider: `gemini`, account: undefined, harness: `native` };
        await settle();
        await openWays();
        expect(button(`Continue on second, keeping`)).toBeUndefined();
        await press(`Continue on second`);
        expect(conversation.selection.turnSettings()).toMatchObject({ agent: `claude` });
        expect(continueTurn.mock.calls).toEqual([[{ carry: false }, pressedOn({ ran: true }), `acc-2`]]);
    });

    // 2026-12-24: "Move to second" pressed, and for a moment the pill read "Move to third", since the chat stood on the
    // second account before its turn was running again.
    it(`names the account a move goes to until the turn runs again`, async () => {
        accountsAt(100, 10, 40);
        const { conversation, continueTurn } = await heldOnFirst();
        jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(false);
        continueTurn.mockImplementation(() => {
            conversation.turn.continuing.value = true;
            return Promise.withResolvers<never>().promise;
        });
        await press(`Move to second`);
        expect(conversation.selection.account.value).toBe(`acc-2`);
        expect(answers()).toEqual([`Wait for me`, `Send again at reset`, `Move to second`]);
        expect(ways()?.disabled).toBe(true);
    });

    // A sandbox without `agent.switchAccount` can't move the conversation, and the card says it needs an update.
    it.each([
        [`an older sandbox`, [100, 10], SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.switchAccount`), true],
        [`every account spent`, [100, 100], [...SANDBOX_ROUTE_NAMES], false],
    ])(`offers no move with %s`, async (_name, used, routes, outdated) => {
        setDaemonRoutes(routes);
        accountsAt(...used);
        await heldOnFirst();
        expect([answers(), ways()]).toEqual([[`Wait for me`, `Send again at reset`], null]);
        expect(document.querySelector(`[data-outdated]`) !== null).toBe(outdated);
    });

    // The answer's write is a round trip, and what a Move promises was dropped with the strip when the chat was switched.
    it(`moves the turn on a Move picked just before the chat was switched away`, async () => {
        accountsAt(100, 10);
        const { conversation } = await heldOnFirst();
        conversation.registered.value = true;
        const moved = jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(true);
        const saved = Promise.withResolvers<void>();
        setBreakPolicy.mockReturnValue(saved.promise);
        await press(`Move to`);
        newChat();
        await settle();
        expect(answers()).toEqual([]);
        saved.resolve();
        await settle();
        expect(moved.mock.calls).toEqual([[pressedOn({ ran: false }), `acc-2`, false, undefined]]);
    });
});

// Anthropic can reopen a spent five-hour window once a week.
describe(`the week's one reset`, () => {
    // The continue was once the strip's emit after the claim, dropped with the strip: the reset spent, the turn still stopped.
    it(`continues the turn it was claimed for, even when the chat was switched away meanwhile`, async () => {
        resetOffer.value = { available: true };
        const claim = Promise.withResolvers<unknown>();
        claimReset.mockReturnValue(claim.promise);
        accountsAt(100, 10);
        const { continueTurn } = await heldOnFirst();
        await press(`Reset limit now`);
        expect(claimReset.mock.calls.map(([account]) => account)).toEqual([`acc-1`]);
        newChat();
        await settle();
        claim.resolve({ result: `reset` });
        await settle();
        expect(continueTurn).toHaveBeenCalledTimes(1);
        expect(continueTurn.mock.calls[0]?.[1]).toEqual(pressedOn({ ran: false }));
    });

    // An answer about the account retires the offer (limitReset.ts); a request that got no real answer keeps it.
    it.each([
        [`changed nothing`, { result: `already_used` }, `already spent`, false],
        [`never landed`, { result: `error`, detail: `The provider answered 503.` }, `503`, true],
    ])(`says why when a claim %s, and does not re-run the turn`, async (_name, claim, said, stays) => {
        resetOffer.value = { available: true };
        claimReset.mockImplementation(async () => {
            resetOffer.value = stays ? resetOffer.value : undefined;
            return claim;
        });
        accountsAt(100, 10);
        const { went } = await heldOnFirst();
        await press(`Reset limit now`);
        expect(paneText()).toContain(said);
        expect([button(`Reset limit now`) !== undefined, went()]).toEqual([stays, []]);
    });

    it(`is not offered where the provider grants none, whatever the meters say`, async () => {
        resetOffer.value = { available: false, reason: `already_used` };
        accountsAt(100, 100);
        await heldOnFirst();
        expect(button(`Reset limit now`)).toBeUndefined();
    });
});

// The provider refused the account outright and no other can serve (accessWall.ts): a bright Continue sent the message
// back into the same refusal (2026-10-28).
it(`stands connecting another account in Continue's place where none can serve, until the chat is pointed at one that can`, async () => {
    const SEAT_OFF = `Your organization has disabled Claude subscription access for Claude Code`;
    const refused = { seatRefusal: SEAT_OFF };
    claudeAre({ label: `Work`, ...refused }, { label: `Home`, ...refused });
    useChat().active.value.selection.apply({ kind: `set`, picks: { account: `acc-1` } });
    const { conversation, went } = await stoppedOn(STOPPED, { chat: undefined, failureCode: `claude-not-entitled`, failure: SEAT_OFF });
    expect(button(`Continue`)).toBeUndefined();
    expect(document.querySelector(`[data-access-wall] a`)?.getAttribute(`href`)).toContain(`/s/sandbox-1/settings/models?open=claude`);
    await press(`Try Work again`);
    expect(went()).toEqual([`continueTurn`]);

    claudeAre({ label: `Work`, ...refused }, { label: `Home` });
    conversation.selection.apply({ kind: `set`, picks: { account: `acc-2` } });
    await settle();
    expect(document.querySelector(`[data-access-wall]`)).toBeNull();
});

/* THE CARD IS THE WORD ON WHAT A PRESS DOES (AgentSummary.chat), whatever this window read before. */
describe(`a strip read off the board's card`, () => {
    const resetsAt = inSeconds(8 * HOUR);
    const spent = { reason: `limit`, resetsAt, held: { ran: true } } as const satisfies TurnEnding;

    // 2026-11-01, true-pine-bgzz: the card in Finished, the composer still saying "Limit reached, work kept".
    it(`says nothing where the card says nothing is to press`, async () => {
        useChat().active.value.recordedEnding.value = { reason: `limit`, readyAt: resetsAt * 1_000, held: { ran: true } };
        await stoppedOn(spent, { status: `idle`, chat: chatStateOf({ status: `idle`, ending: spent, continues: { id: `r1` } }) });
        expect([button(`Continue`), button(`Try now`), answers()]).toEqual([undefined, undefined, []]);
    });

    // From a sandbox that states its chat, and from one older than that.
    it.each([
        [`the chat`, { chat: chatStateOf({ status: `error`, ending: spent, continues: { id: `r7` } }) }, `r7`],
        [`the press alone`, { chat: undefined, press: { kind: `continue`, ending: spent } }, undefined],
    ] as const)(`goes on, in a window reloaded after the refusal, from a card that states %s`, async (_name, stated, offer) => {
        const { continueTurn } = await stoppedOn(spent, { failureCode: `rate_limit`, limitResetsAt: resetsAt, limitHeld: true, ...stated });
        await press(`Continue`);
        expect(continueTurn).toHaveBeenCalledWith({}, { pickUp: { reason: `limit`, readyAt: resetsAt * 1_000, held: { ran: true } }, offer });
    });
});

it(`shows one copy of a checklist restored by failed retries in an older transcript`, async () => {
    const todos = [{ content: `Build the picker`, status: `pending` as const }];
    useChat().active.value.transcript.restoreMessages([
        { role: `user`, text: `fix the picker` },
        { role: `assistant`, text: ``, todos },
        { role: `notice`, text: `Sent again after the allowance ran out.` },
        { role: `assistant`, text: ``, todos },
    ]);
    await mountPanel();
    expect(document.body.textContent?.match(/Build the picker/g)).toHaveLength(1);
});
