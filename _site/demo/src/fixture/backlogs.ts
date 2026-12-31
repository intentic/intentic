import type { Backlog, BacklogItem, BacklogItemState, BacklogPace } from "@intentic/sandbox-contract/schemas/backlogs";
import type { WaitingFinding } from "@intentic/sandbox-contract/schemas/findings";
import { demoMode, demoQuiet, deskEdition, freshEdition } from "../mode";
import { demoState } from "../states";

// What the sandbox works through in batches: a long list of other projects' changes, a shorter one of talks to watch, and
// the problems found through the day that wait for the night. Served where the board holds everything (mode full, busy), or
// anywhere `?batches=` asks for one standing of the first list.

export interface DemoBacklog extends Pick<Backlog, `id` | `title` | `brief` | `order`> {
    size: number;
    pace: BacklogPace;
    group?: string;
    items: BacklogItem[];
    /** The items being worked on. */
    batch?: string[];
    conversationId?: string;
    trouble?: string;
    lastAt?: number;
}

const DAY = 86_400_000;
const asked = demoState(`batches`);
const served = asked === undefined ? !demoQuiet() && !deskEdition && !freshEdition && (demoMode.id === `full` || demoMode.id === `busy`) : asked !== `empty`;

const CHANGES = [
    `Retry a webhook with the key it was first sent with`,
    `Keep the cart when a session is renewed mid-checkout`,
    `Round per line, not on the total, for tax`,
    `Give up on a payment intent after its 24 hours`,
    `Stream large exports in place of building them in memory`,
    `Read the locale from the account before the browser`,
];
const WHY = [
    `A retried webhook made a second charge there. They send the first key again, so the provider answers with the first charge.`,
    `Shoppers lost the cart when their session ran out on the payment page. They carry the cart over to the renewed one.`,
    `Tax was off by a cent on long orders. They round each line, as the invoice does.`,
];
const SOURCES = [`medusajs/medusa`, `saleor/saleor`, `vendure-ecommerce/vendure`];

const items = (now: number, waiting: number): BacklogItem[] => {
    const settled: BacklogItemState[] = [...Array.from({ length: 41 }, () => `nothing` as const), ...Array.from({ length: 17 }, () => `done` as const)];
    const states: BacklogItemState[] = [...settled, ...Array.from({ length: waiting }, () => `waiting` as const)];
    return states.map((state, at) => ({
        id: `change-${at}`,
        title: CHANGES[at % CHANGES.length] ?? ``,
        url: `https://github.com/${SOURCES[at % SOURCES.length] ?? ``}/pull/${2_000 + at}`,
        group: SOURCES[at % 7 === 0 ? 1 : at % 5 === 0 ? 2 : 0] ?? ``,
        at: Math.round(now - 150 * DAY + at * ((150 * DAY) / states.length)),
        detail: WHY[at % WHY.length] ?? ``,
        state,
        tries: 0,
        ...(state === `waiting` ? {} : { settledAt: now - 2 * DAY + at * 60_000 }),
    }));
};

const ASKS: readonly Pick<BacklogItem, `title` | `note`>[] = [
    { title: `Charge the deposit when the order ships`, note: `Ours charges at checkout. Doing the same means every shop's payout moves by days, and the terms page says otherwise. Should it change?` },
    { title: `Drop the guest checkout's e-mail check`, note: `They dropped it and lost a tenth of their receipts to typos. We still have it, and support asks for it to go every month.` },
    { title: `Move sessions to signed cookies`, note: `It would end the Redis bill, and sign everybody out once.` },
    { title: `Stop retrying a card after the third decline`, note: `We retry seven times over three weeks; the issuer now counts that against us.` },
    { title: `Show stock per warehouse`, note: `Worth it only if you sell from more than one place soon.` },
];
const asks = (now: number, count: number): BacklogItem[] =>
    ASKS.slice(0, count).map((ask, at) => ({ ...ask, id: `ask-${at}`, url: `https://github.com/medusajs/medusa/pull/${3_100 + at}`, group: `medusajs/medusa`, at: now - (60 - at) * DAY, state: `ask`, tries: 0, settledAt: now - at * 3_600_000 }));

const PACES: Record<Exclude<NonNullable<typeof asked>, `empty`>, BacklogPace> = {
    going: { kind: `going`, until: { kind: `batches`, left: 12 } },
    daily: { kind: `daily`, at: `08:00` },
    off: { kind: `off` },
    "caught-up": { kind: `going` },
    stopped: { kind: `off` },
};

export const demoBacklogs = (now: number): DemoBacklog[] => {
    if (!served) {
        return [];
    }
    const state = asked === undefined || asked === `empty` ? `daily` : asked;
    const list = [...items(now, state === `caught-up` ? 0 : 486), ...asks(now, state === `caught-up` ? 0 : state === `daily` ? 2 : 5)];
    const batch = state === `going` ? list.filter((item) => item.state === `waiting`).slice(0, 5).map(({ id }) => id) : undefined;
    const first: DemoBacklog = {
        id: `other-shops`,
        title: `Changes in other shops`,
        brief: `Read the change. If ours has the same problem, fix it with a test. If only the owner can decide it, ask.`,
        order: `oldest`,
        size: 5,
        pace: PACES[state],
        conversationId: `backlog-other-shops`,
        lastAt: now - 5 * 3_600_000,
        items: list.map((item) => (batch?.includes(item.id) === true ? (item.id === batch[0] ? { ...item, state: `done`, settledAt: now } : { ...item, state: `working` }) : item)),
        ...(batch === undefined ? {} : { batch }),
        ...(state === `stopped` ? { trouble: `Switched off after two batches in a row ended with no word on what came of any item.` } : {}),
    };
    const talks: DemoBacklog = {
        id: `talks`,
        title: `Talks to watch`,
        brief: `Watch the talk and note what applies to the shop.`,
        order: `newest`,
        size: 3,
        pace: { kind: `off` },
        items: Array.from({ length: 34 }, (_unused, at) => ({ id: `talk-${at}`, title: `Talk ${at + 1}`, at: now - at * 3 * DAY, state: `waiting`, tries: 0 })),
    };
    return asked === undefined ? [first, talks] : [first];
};

export const demoFindings = (now: number): WaitingFinding[] =>
    served
        ? [
              { id: `finding-refund-twice`, title: `Refund e-mail goes out twice when the webhook is retried`, url: `https://github.com/acme/shop/issues/512`, since: now - 3 * 3_600_000, source: `intentic.forge-inbox`, left: false },
              { id: `finding-undici`, title: `undici 7.2.0 has a moderate advisory`, since: now - 7 * 3_600_000, source: `intentic.product-health`, left: false },
              { id: `finding-search-slow`, title: `Search takes 4 s for one shop in twenty`, url: `https://eu.posthog.com/project/1/error_tracking`, since: now - 11 * 3_600_000, source: `intentic.product-health`, left: false },
              { id: `finding-typo`, title: `Typo on the returns page`, url: `https://github.com/acme/shop/issues/498`, since: now - 26 * 3_600_000, source: `intentic.forge-inbox`, left: true },
          ]
        : [];
