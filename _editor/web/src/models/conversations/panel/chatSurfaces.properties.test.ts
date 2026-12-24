/* ONE CONVERSATION, FIVE SURFACES, ONE STORY. The chat's pick-up strip, its composer (what Send means, whether Stop
   stands in its slot), the board card's Send again / Send at reset, the tab's header glyph and the live line's ending all
   read one conversation's state, and they disagreed: a card in Finished beside a composer still offering a limit's
   Continue (2026-11-01, true-pine-bgzz), a composer reading idle over a turn the card said ran (2026-10-28,
   snug-condor-4nbi), a strip greyed under "awaiting reset" for a reset nobody knew beside an enabled Send again. Every
   card state the board can be handed (each status, each ending the sandbox states, as its chat or, from an older one, as
   its press, each reset, a booked re-run or none) is read here with every window state (streaming or not, its last read
   of the record absent, the card's or another) and every reading of the account a press would run on, and the surfaces
   must agree by the rules each one's own comments state. */
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import { NO_PRESS } from "@intentic/sandbox-contract/schemas/agent-press";
import { AgentStatusSchema, type AgentStatus } from "@intentic/sandbox-contract/schemas/agents";
import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { computed } from "vue";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { agentStatusMeta } from "../../agent-status/agentStatus-meta";
import { type AgentStanding, limited } from "../../agent-status/agentStatus-standing";
import { chatOf } from "../../agent-status/chatOf";
import { sendBlockOf } from "../../providers/sendAvailability";
import { spentUntilOf } from "../accounts/runServing";
import { type PickUp, pickUpNext, pickUpOf, pickUpOfChat, pickUpReady, pressOnlyStop } from "../endings/pickUp";
import { cardPressWay, goesAtReopen, pressWayOf } from "../endings/pressWay";
import { Conversation } from "../session/conversation";
import { runningTurn } from "../../../testing/runningTurn";
import { type ComposerSituation, continueVisible, sendIntentOf } from "../../../features/chat/composer/composerIntent";
import { statusLookOf } from "../../../features/chat/tabs/statusLook";
import { conversationView } from "./useChat-view";

afterEach(() => resetSandboxScope());

const NOW = Date.now();
const S = (ms: number): number => Math.round(ms / 1_000);
const RESETS: readonly (readonly [string, number | undefined])[] = [
    [`ahead`, S(NOW + 2 * 3_600_000)],
    [`unknown`, undefined],
    [`past`, S(NOW - 60_000)],
];

type Card = AgentStanding & { readonly run?: string; readonly updatedAt?: number };

// Each way a card can say its last turn ended, by name, and the failure filed beside it: nothing left to go on from, or an
// ending a press carries on, whether the sandbox states it as its chat or, from an older one, as its press.
interface EndingCase {
    readonly name: string;
    readonly ending: TurnEnding | undefined;
    readonly failureCode?: string;
    // Until when the sandbox says pressing again is refused the same way (the offer's `restsUntil`).
    readonly restsUntil?: number;
}
const endingCases = (resetsAt: number | undefined): readonly EndingCase[] => {
    const limit = (held?: { readonly ran: boolean }): TurnEnding => {
        const ending: TurnEnding = resetsAt === undefined ? { reason: `limit` } : { reason: `limit`, resetsAt };
        return held === undefined ? ending : { ...ending, held };
    };
    return [
        { name: `none`, ending: undefined },
        { name: `stopped`, ending: { reason: `stopped` } },
        { name: `stopped, held`, ending: { reason: `stopped`, held: { ran: true } } },
        { name: `stopped, press only`, ending: { reason: `stopped`, held: { ran: true, pressOnly: true } }, failureCode: `turn-cap` },
        { name: `limit, unheld`, ending: limit(), failureCode: `rate_limit` },
        { name: `limit, held ran`, ending: limit({ ran: true }), failureCode: `rate_limit` },
        { name: `limit, held at the door`, ending: limit({ ran: false }), failureCode: `rate_limit` },
        { name: `limit, just refused`, ending: limit({ ran: false }), failureCode: `rate_limit`, restsUntil: NOW + 60_000 },
        { name: `outage`, ending: { reason: `outage` }, failureCode: `provider-outage` },
        { name: `flagged`, ending: { reason: `flagged`, held: { ran: true } }, failureCode: `safeguard-flagged` },
    ];
};

const cardWith = (status: AgentStatus, { ending, failureCode, restsUntil }: EndingCase, resetsAt: number | undefined, rerun: boolean, older: boolean): Card => {
    let card: Card = { status, attention: NO_ATTENTION, run: `r-card`, updatedAt: 2_000 };
    if (failureCode !== undefined) {
        card = { ...card, failureCode };
    }
    if (ending?.reason === `limit`) {
        card = { ...card, limitHeld: ending.held !== undefined };
        if (resetsAt !== undefined) {
            card = { ...card, limitResetsAt: resetsAt };
        }
    }
    const next = rerun ? ({ kind: `rerun`, at: NOW + 3 * 3_600_000 } as const) : undefined;
    card = next === undefined ? card : { ...card, next };
    if (older) {
        return { ...card, press: ending === undefined ? NO_PRESS : { kind: `continue`, ending } };
    }
    // A land is stated over the standing under it (the daemon's registry).
    const under = status === `landing` ? (ending === undefined ? `idle` : `stopped`) : status;
    const continues = ending === undefined ? undefined : restsUntil === undefined ? { id: `r1` } : { id: `r1`, restsUntil };
    return { ...card, chat: chatStateOf({ status: under, next, ending, run: card.run, continues }) };
};

// What this window last read of the conversation's record: nothing, the ending the card states, or another one.
const WINDOWS: readonly (readonly [string, (ending: TurnEnding | undefined) => PickUp | undefined])[] = [
    [`nothing`, () => undefined],
    [`same`, (ending) => (ending === undefined ? undefined : pickUpOf(ending))],
    [`different`, (ending) => ({ reason: ending?.reason === `outage` ? `stopped` : `outage` })],
];

// The account the press would run on: nothing read, room, spent until the card's own reopen (or with none named), or
// signed out.
const accountsFor = (resetsAt: number | undefined): readonly (readonly [string, AccountState | undefined])[] => [
    [`none read`, undefined],
    [`ready`, { kind: `ready`, room: 40 }],
    [`spent`, resetsAt === undefined ? { kind: `spent` } : { kind: `spent`, reopensAt: resetsAt }],
    [`signed out`, { kind: `blocked`, fix: `reconnect`, reason: `signed out` }],
];

// The snapshot the composer builds over the view (composerSend.ts), an empty box on a connected chat.
const situationOf = (live: boolean, waitingOnYou: boolean, pickUp: PickUp | undefined, account: AccountState | undefined): ComposerSituation => {
    let atReopen: `book` | `arm` | undefined = `book`;
    if (pickUp?.reason === `flagged`) {
        atReopen = undefined;
    } else if (pickUp?.reason === `limit` && pickUp.held !== undefined) {
        atReopen = `arm`;
    }
    return {
        staged: false,
        attached: false,
        uploading: false,
        uploadFailed: false,
        voiceAgent: false,
        editing: false,
        pendingPlan: false,
        streaming: live,
        awaitingDecision: false,
        waitingOnYou,
        steerable: true,
        pickUp: pickUp === undefined ? undefined : { ready: pickUpReady(pickUp, NOW), atReopen },
        queued: 0,
        connected: true,
        spentUntil: spentUntilOf(account, NOW),
        accountBlock: sendBlockOf(account),
    };
};

// One card state as one window reads it: the view a pane builds over the card (useChat-view.ts) and what it shows.
const windowOn = (card: Card, own: PickUp | undefined, streaming: boolean) => {
    const chat = new Conversation(`c1`);
    const view = conversationView(
        computed(() => chat),
        () => card,
        jest.fn((_: Conversation) => Promise.resolve()),
    );
    chat.recordedEnding.value = own;
    if (streaming) {
        runningTurn(chat.turn);
    }
    const ending = view.ending.value;
    return {
        shown: view.pickUp.value,
        ending,
        live: view.turnLive.value && ending === undefined,
        stoppable: view.turnStoppable.value && ending === undefined,
        waitingOnYou: view.waitingOnYou.value,
        look: statusLookOf(chat, card),
    };
};
type WindowReading = ReturnType<typeof windowOn>;

// Every rule one card state, read in one window against one account reading, breaks, by name.
const brokenRules = (card: Card, streaming: boolean, reading: WindowReading, account: AccountState | undefined): readonly string[] => {
    const { shown, ending, live, stoppable, look } = reading;
    const situation = situationOf(live, reading.waitingOnYou, shown, account);
    const strip = continueVisible(situation);
    const intent = sendIntentOf(situation);
    const spentUntil = spentUntilOf(account, NOW);
    const way =
        shown === undefined
            ? undefined
            : pressWayOf({ pickUp: shown, state: account, spentUntil, accessWall: false, reachable: true, continuing: false, now: NOW });
    const cardWay = cardPressWay(card, NOW);
    const nobodyEnded = card.status === `running` || card.status === `resuming`;
    const midTurn = intent === `steer` || intent === `queue` || intent === `parked`;
    const chat = chatOf(card);
    const said = pickUpOfChat(chat);
    const rules: readonly (readonly [string, boolean])[] = [
        // The header is the card's word whenever there is a card (statusLook.ts).
        [`the header and the card apart`, look.label !== agentStatusMeta(card.status).label],
        // This window's own stream: nothing to pick up while the turn the strip was about is being replaced, and until a
        // person ends it (here or anywhere: the card's `stopping`), the composer takes words for it and Stop ends it.
        [`a strip over this window's own stream`, streaming && shown !== undefined],
        [`the composer idle over this window's own stream`, streaming && ending === undefined && !midTurn],
        [`no Stop over this window's own stream`, streaming && ending === undefined && !stoppable],
        [
            `a Stop made anywhere not shown over this window's own stream`,
            streaming && (card.status === `stopping` || card.status === `dismissing`) && ending !== card.status,
        ],
        // The strip is the card's word, whatever this window read of the record before (useChat-view.ts pickUp).
        [`the strip apart from the card`, !streaming && JSON.stringify(shown) !== JSON.stringify(said)],
        [`a strip beside a Stop`, stoppable && shown !== undefined],
        // Each press the sandbox offers is there to make, and none it does not (AgentSummary.chat's offers).
        [`a Stop the sandbox does not offer`, !streaming && ending === undefined && stoppable !== (offerOf(chat, `stop`) !== undefined)],
        [`a strip the sandbox takes no Continue for`, shown !== undefined && offerOf(chat, `continue`) === undefined],
        [`no strip where it takes one`, !streaming && offerOf(chat, `continue`) !== undefined && shown === undefined],
        // A turn the card says runs, nobody having ended it: the composer takes words for it and the header spins; Stop ends
        // a run, never a resume, which has none (turn-doors.ts stopTurn).
        [`the composer idle over a turn the card says runs`, nobodyEnded && !midTurn],
        [`the header still over a turn the card says runs`, nobodyEnded && look.spin !== true],
        [`no Stop over a run the card says goes`, card.status === `running` && !stoppable],
        [`a Stop over a resume`, !streaming && card.status === `resuming` && stoppable],
        // A Stop or a dismissal made anywhere is the ending here too, and the composer reads the turn as over from it.
        [`a Stop made elsewhere not shown`, !streaming && (card.status === `stopping` || card.status === `dismissing`) && ending !== card.status],
        [`words for a turn already ended`, ending !== undefined && (midTurn || stoppable)],
        // A land is no turn: words sent then start their own, and nothing is there to stop.
        [`a land read as a turn`, !streaming && (card.status === `landing` || card.status === `landed`) && (live || stoppable)],
        // Shown, the strip always has a press that goes, or says why it rests (pressWay.ts).
        [`a strip whose press neither goes nor says why`, strip && way !== undefined && !way.enabled && way.rest === undefined],
        [`a rest nobody asked for`, way?.rest !== undefined && way.rest !== `cooling`],
        // A turn held for a press alone: nothing carries it on by itself, whatever the answer (pickUp.ts pressOnlyStop).
        [`a press-only stop that goes by itself`, shown !== undefined && pressOnlyStop(shown) && pickUpNext(shown, `retry`, NOW) !== undefined],
        // The board card's press and the strip's solid one go the same way for the same spent allowance (pressWay.ts).
        [`the card's press neither goes nor says why`, cardWay !== undefined && !cardWay.enabled && cardWay.rest !== `cooling`],
        [`the card's press and the strip's resting apart`, !streaming && way !== undefined && cardWay !== undefined && cardWay.rest !== way.rest],
        [
            `the card's Send at reset and the strip's reopen press apart`,
            !streaming &&
                limited(card) &&
                said?.reason === `limit` &&
                account?.kind === `spent` &&
                cardWay !== undefined &&
                way !== undefined &&
                goesAtReopen(cardWay) !== goesAtReopen(way),
        ],
    ];
    return rules.filter(([, broken]) => broken).map(([rule]) => rule);
};

// Every card state the board can be handed, with its name: each status, ending, reset and booked re-run or none, as this
// sandbox states it and as an older one does.
const everyCard = () =>
    AgentStatusSchema.options.flatMap((status) =>
        RESETS.flatMap(([resetName, resetsAt]) =>
            endingCases(resetsAt).flatMap((endingCase) =>
                [false, true].flatMap((rerun) =>
                    [false, true].map((older) => ({
                        name: `${status} / ending ${endingCase.name} / reset ${resetName} / rerun=${rerun} / older=${older}`,
                        card: cardWith(status, endingCase, resetsAt, rerun, older),
                        ending: endingCase.ending,
                        resetsAt,
                    })),
                ),
            ),
        ),
    );

describe(`every surface of one conversation`, () => {
    test(`tells one story, for every card, window and account`, () => {
        const wrong: string[] = [];
        let count = 0;
        const cards = everyCard();
        for (const { name, card, ending, resetsAt } of cards) {
            const windows = WINDOWS.flatMap(([windowName, ownOf]) => [false, true].map((streaming) => ({ windowName, own: ownOf(ending), streaming })));
            for (const { windowName, own, streaming } of windows) {
                const reading = windowOn(card, own, streaming);
                const accounts = accountsFor(resetsAt);
                count += accounts.length;
                const broken = accounts.flatMap(([accountName, account]) =>
                    brokenRules(card, streaming, reading, account).map((rule) => `${rule} [${accountName}]`),
                );
                if (broken.length > 0 && wrong.length < 16) {
                    wrong.push(`${name} / window ${windowName} / streaming=${streaming}: ${[...new Set(broken)].join(`; `)}`);
                }
            }
        }
        expect(wrong).toEqual([]);
        expect(cards.length).toBe(AgentStatusSchema.options.length * RESETS.length * 10 * 2 * 2);
        expect(count).toBe(cards.length * WINDOWS.length * 2 * 4);
        // Nine thousand chats read four ways each: seconds alone, longer on a machine busy with other suites.
    }, 300_000);
});
