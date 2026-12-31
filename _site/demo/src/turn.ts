import type { AgentEvent, AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { isTurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { TranscriptFold, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { DESK_FEATURED_ID, OCTOBER_AFTER, OCTOBER_BEFORE } from "./fixture/desk";
import { CHECKOUT_LIB_AFTER, CHECKOUT_LIB_BEFORE, CHECKOUT_ROUTE } from "./fixture/workspace";
import { PRICING_SHOT_PATH } from "./fixture/browserShots";
import { demoMode, demoQuiet } from "./mode";
import { runIdOf } from "./fixture/chats/chatFacts";
import { demoState } from "./states";
import type { StreamSink } from "@intentic/contract-serve";

// `/agent/attach`: rows on the head, then every patch and fact as it lands, folded by the same function the daemon uses
// (transcript-fold.ts) over a scripted `AgentEvent` sequence instead of a real agent. `plan` and `question` frames park
// the turn until `POST /agent/reply` resolves, same as the daemon.

/** One recorded beat: wait, then emit. `park` holds the script until the app replies to that requestId, or, with
 *  `answer`, until that reply is given for the visitor once `answer.after` passes with nobody answering. */
export interface Beat {
    readonly after: number;
    readonly event: AgentEvent;
    readonly park?: string;
    readonly answer?: { readonly after: number; readonly reply: AgentReply };
    /** What the turn does instead of the rest of its script, for a reply that asks for something else; undefined goes on. */
    readonly instead?: (reply: AgentReply | undefined) => readonly Beat[] | undefined;
}

// Two pictures of a run being written are of two moments: `?run=at-once` plays it straight to where it next waits for a person.
const atOnce = demoState(`run`) === `at-once`;

const TODOS = [
    `Read the pricing page and the current checkout stub`,
    `Add a POST /checkout/session endpoint`,
    `Wire the pricing page's CTA to it`,
    `Cover the redirect with a test`,
];

const todos = (done: number, running: number): AgentEvent => ({
    kind: `todos`,
    items: TODOS.map((content, index) =>
        index === running ? { content, status: `in_progress`, activeForm: content } : { content, status: index < done ? `completed` : `pending` },
    ),
});

// Featured run: opens on a plan card, works through four todos, ends on a question.
const FEATURED: Beat[] = [
    { after: 300, event: { kind: `init`, model: `claude-sonnet-5` } },
    { after: 200, event: { kind: `mode`, mode: `plan` } },
    // What a runtime's own plugin shows (sandbox-contract events/agent-ui.ts): a status line beside the composer for as
    // long as the turn runs, and a notice that stays in the transcript.
    { after: 200, event: { kind: `agent_status`, key: `stripe`, text: `Stripe test mode: keys from .env.test`, source: `stripe-kit` } },
    {
        after: 200,
        event: { kind: `agent_notice`, level: `warning`, text: `.env holds a live STRIPE_SECRET_KEY; this turn uses test mode only.`, source: `stripe-kit` },
    },
    {
        after: 400,
        event: {
            kind: `thinking`,
            text: `The pricing page already has a CTA, so the work is the session endpoint and the redirect. Let me read both sides first.`,
        },
    },
    {
        after: 700,
        event: {
            kind: `tool_call`,
            id: `tc_read_pricing`,
            name: `Read`,
            category: `read`,
            status: `in_progress`,
            target: `web/src/pricing/PricingPage.tsx`,
            locations: [{ path: `web/src/pricing/PricingPage.tsx`, line: 42 }],
        },
    },
    {
        after: 900,
        event: {
            kind: `tool_call_update`,
            id: `tc_read_pricing`,
            status: `completed`,
            content: [{ type: `text`, text: `84 lines · the CTA calls checkout() from ../lib/checkout, which currently throws NotImplemented.` }],
        },
    },
    {
        after: 600,
        event: {
            kind: `plan`,
            requestId: `req_plan_checkout`,
            text: `## Add Stripe checkout

1. **\`api/src/routes/checkout.ts\`**: a \`POST /checkout/session\` route that creates a Stripe Checkout session for the requested price and returns its URL.
2. **\`web/src/lib/checkout.ts\`**: replace the \`NotImplemented\` stub with a call to that route, then redirect.
3. **\`web/src/pricing/CheckoutPanel.tsx\`**: surface the pending + failed states on the CTA.
4. **Test**: cover the redirect and the failure path in \`web/tests/checkout.spec.ts\`.

Prices come from the existing \`STRIPE_PRICE_*\` env vars, so nothing new needs provisioning.`,
        },
        park: `req_plan_checkout`,
    },
    { after: 200, event: { kind: `mode`, mode: `bypassPermissions` } },
    { after: 300, event: todos(0, 0) },
    { after: 500, event: { kind: `delta`, text: `Approved, writing the endpoint first.` } },
    { after: 400, event: { kind: `text_end` } },
    { after: 300, event: todos(1, 1) },
    {
        after: 500,
        event: {
            kind: `tool_call`,
            id: `tc_write_route`,
            name: `Write`,
            category: `edit`,
            status: `in_progress`,
            target: `api/src/routes/checkout.ts`,
            locations: [{ path: `api/src/routes/checkout.ts` }],
        },
    },
    {
        after: 1_100,
        event: {
            kind: `tool_call_update`,
            id: `tc_write_route`,
            status: `completed`,
            content: [{ type: `diff`, path: `api/src/routes/checkout.ts`, newText: CHECKOUT_ROUTE }],
        },
    },
    { after: 300, event: { kind: `context_usage`, tokens: 82_400, contextWindow: 200_000 } },
    { after: 400, event: todos(2, 2) },
    {
        after: 400,
        event: {
            kind: `tool_call`,
            id: `tc_edit_cta`,
            name: `Edit`,
            category: `edit`,
            status: `in_progress`,
            target: `web/src/lib/checkout.ts`,
            locations: [{ path: `web/src/lib/checkout.ts`, line: 12 }],
        },
    },
    {
        after: 900,
        event: {
            kind: `tool_call_update`,
            id: `tc_edit_cta`,
            status: `completed`,
            content: [{ type: `diff`, path: `web/src/lib/checkout.ts`, oldText: CHECKOUT_LIB_BEFORE, newText: CHECKOUT_LIB_AFTER }],
        },
    },
    // A look at the page mid-turn: the turn's strip shows it while the turn is still working, for the reader to steer by.
    {
        after: 400,
        event: {
            kind: `tool_call`,
            id: `tc_shot_pricing`,
            name: `Browser take screenshot`,
            category: `other`,
            status: `in_progress`,
            target: `localhost:5173/pricing`,
        },
    },
    {
        after: 800,
        event: {
            kind: `tool_call_update`,
            id: `tc_shot_pricing`,
            status: `completed`,
            content: [{ type: `image`, path: PRICING_SHOT_PATH }],
        },
    },
    // Named bare, as agents do once the folder is said: the name links to the picture it took (namedPictures.ts).
    { after: 300, event: { kind: `delta`, text: `The CTA now shows its pending state: \`pricing-cta.svg\`.` } },
    { after: 200, event: { kind: `text_end` } },
    { after: 400, event: { kind: `terminal`, session: `agent-checkout-stripe` } },
    {
        after: 300,
        event: {
            kind: `tool_call`,
            id: `tc_bash_test`,
            name: `Bash`,
            category: `execute`,
            status: `in_progress`,
            target: `pnpm -C web test checkout`,
        },
    },
    { after: 300, event: todos(3, 3) },
    {
        after: 1_400,
        event: {
            kind: `tool_call_update`,
            id: `tc_bash_test`,
            status: `completed`,
            content: [
                { type: `text`, text: `✓ web/tests/checkout.spec.ts (3)\n\nTest Files  1 passed (1)\n     Tests  3 passed (3)\n  Duration  2.14s` },
            ],
        },
    },
    { after: 400, event: { kind: `delta`, text: `Endpoint, client call and test are in. One decision left before I touch the CTA's copy.` } },
    { after: 300, event: { kind: `text_end` } },
    {
        after: 500,
        event: {
            kind: `question`,
            requestId: `req_question_cta`,
            questions: [
                {
                    question: `What should the CTA do while the Stripe redirect is in flight?`,
                    header: `CTA state`,
                    multiSelect: false,
                    options: [
                        {
                            label: `Inline spinner (Recommended)`,
                            description: `Keep the button in place, swap the label for a spinner. No layout shift.`,
                        },
                        { label: `Full-page overlay`, description: `Block the page while redirecting, heavier, but nothing else is clickable.` },
                        { label: `Optimistic navigate`, description: `Move to /welcome immediately and reconcile when Stripe answers.` },
                    ],
                },
            ],
        },
        park: `req_question_cta`,
    },
    { after: 400, event: todos(4, -1) },
    { after: 300, event: { kind: `delta`, text: `Done, the CTA shows an inline spinner, and the whole flow is covered.` } },
    { after: 300, event: { kind: `text_end` } },
    { after: 300, event: { kind: `usage`, account: `ada@acme.dev`, costUsd: 1.84, inputTokens: 184_320, outputTokens: 21_460 } },
    { after: 200, event: { kind: `worktree`, branch: `agent/checkout-stripe`, base: `4f1c8ab` } },
    { after: 200, event: { kind: `done` } },
];

const DESK_TODOS = [`Read the October draft`, `Put the sale first and cut the opening`, `Keep the hours and the workshops`, `Check the length`];

const homeTodos = (done: number, running: number): AgentEvent => ({
    kind: `todos`,
    items: DESK_TODOS.map((content, index) =>
        index === running ? { content, status: `in_progress`, activeForm: content } : { content, status: index < done ? `completed` : `pending` },
    ),
});

// The desk's featured run: the same shape as the code one (a plan card, work through the list, a question at the end),
// on a newsletter rather than a checkout, in the words a maker reads. No terminal beat: nothing here is run.
const DESK_FEATURED: Beat[] = [
    { after: 300, event: { kind: `init`, model: `claude-sonnet-5` } },
    { after: 200, event: { kind: `mode`, mode: `plan` } },
    {
        after: 400,
        event: {
            kind: `thinking`,
            text: `The sale is the news and it is buried under a long opening. Let me read the draft before deciding what moves.`,
        },
    },
    {
        after: 700,
        event: {
            kind: `tool_call`,
            id: `tc_read_october`,
            name: `Read`,
            category: `read`,
            status: `in_progress`,
            target: `newsletter/october.md`,
            locations: [{ path: `newsletter/october.md`, line: 1 }],
        },
    },
    {
        after: 900,
        event: {
            kind: `tool_call_update`,
            id: `tc_read_october`,
            status: `completed`,
            content: [{ type: `text`, text: `19 lines · a long opening, then the sale, the November hours and the workshops.` }],
        },
    },
    {
        after: 600,
        event: {
            kind: `plan`,
            requestId: `req_plan_october`,
            text: `## Rewrite October around the sale

1. **Open with the offer.** One bold line: 20% off until the 31st, and the code. The "grab a cup of tea" opening goes.
2. **What is in the sale**, as its own short item: the ceramics, the aprons, the last prints.
3. **Keep the November hours and the workshops**, each cut to two sentences.
4. **Same sign-off** as every month.

It comes out about half the length. Nothing you wanted said is dropped.`,
        },
        park: `req_plan_october`,
    },
    { after: 200, event: { kind: `mode`, mode: `bypassPermissions` } },
    { after: 300, event: homeTodos(1, 1) },
    { after: 500, event: { kind: `delta`, text: `Rewriting it now, sale first.` } },
    { after: 400, event: { kind: `text_end` } },
    {
        after: 500,
        event: {
            kind: `tool_call`,
            id: `tc_edit_october`,
            name: `Edit`,
            category: `edit`,
            status: `in_progress`,
            target: `newsletter/october.md`,
            locations: [{ path: `newsletter/october.md`, line: 1 }],
        },
    },
    {
        after: 1_100,
        event: {
            kind: `tool_call_update`,
            id: `tc_edit_october`,
            status: `completed`,
            content: [{ type: `diff`, path: `newsletter/october.md`, oldText: OCTOBER_BEFORE, newText: OCTOBER_AFTER }],
        },
    },
    { after: 300, event: { kind: `context_usage`, tokens: 9_800, contextWindow: 200_000 } },
    { after: 400, event: homeTodos(3, 3) },
    { after: 400, event: { kind: `delta`, text: `It is 11 lines now, down from 19. One thing to decide before I call it done.` } },
    { after: 300, event: { kind: `text_end` } },
    {
        after: 500,
        event: {
            kind: `question`,
            requestId: `req_question_subject`,
            questions: [
                {
                    question: `Should the subject line carry the offer too?`,
                    header: `Subject line`,
                    multiSelect: false,
                    options: [
                        { label: `Yes, "20% off until the 31st" (Recommended)`, description: `Says the news before the email is opened.` },
                        { label: `Keep "Studio news · October"`, description: `The same subject as every month; the offer waits inside.` },
                    ],
                },
            ],
        },
        park: `req_question_subject`,
    },
    { after: 400, event: homeTodos(4, -1) },
    { after: 300, event: { kind: `delta`, text: `Done. The subject line carries the offer, and the draft is ready to send.` } },
    { after: 300, event: { kind: `text_end` } },
    { after: 300, event: { kind: `usage`, account: `ada@acme.dev`, costUsd: 0.09, inputTokens: 12_400, outputTokens: 1_640 } },
    { after: 200, event: { kind: `worktree`, branch: `agent/october-sale`, base: `2c7e91a` } },
    { after: 200, event: { kind: `done` } },
];

// How long a turn the visitor sends is prepared before its request leaves, a real one's few seconds cut short: long
// enough to stop it, or to pick another account, with nothing sent.
const PREPARING_MS = 2_500;

// Reply to anything the visitor sends; kept short, since a long canned monologue would read as an advert.
const replyScript = (prompt: string): Beat[] => [
    { after: PREPARING_MS, event: { kind: `sent` } },
    { after: 250, event: { kind: `init`, model: `claude-sonnet-5` } },
    {
        after: 350,
        event: {
            kind: `thinking`,
            text: `The visitor asked: "${prompt}". This is the demo workspace, so I can look, but the real answer is their own sandbox.`,
        },
    },
    {
        after: 600,
        event: {
            kind: `tool_call`,
            id: `tc_demo_read`,
            name: `Read`,
            category: `read`,
            status: `in_progress`,
            target: `README.md`,
            locations: [{ path: `README.md`, line: 1 }],
        },
    },
    {
        after: 700,
        event: {
            kind: `tool_call_update`,
            id: `tc_demo_read`,
            status: `completed`,
            content: [{ type: `text`, text: `acme-shop, a two-repo demo workspace.` }],
        },
    },
    {
        after: 500,
        event: {
            kind: `delta`,
            text: `This is a **recorded workspace**, I can show you every surface, but I can't run your code from here.\n\nStart a sandbox on your own machine and the same agent works on your repos, with your keys, under your branch protection.`,
        },
    },
    { after: 300, event: { kind: `text_end` } },
    { after: 200, event: { kind: `done` } },
];

// One playing run: holds rows folded live, so any client (reload, second tab, remount) can join mid-turn via the head +
// patches/facts contract. Parks are promises the reply route resolves, same suspension the daemon uses.
export interface Run {
    readonly id: string;
    readonly conversationId: string;
    readonly prompt: string;
    readonly messageId: string | undefined;
    readonly startedAt: number;
    resolve: (requestId: string, reply: AgentReply) => void;
    /** Attach a consumer: rows so far, then live until the run ends or it goes away. */
    attach: (sink: StreamSink<AttachFrame>) => void;
    /** Whether nothing of it has been sent yet: a stop then takes every row it drew with it. */
    unsent: () => boolean;
    stop: () => void;
}

const wait = (ms: number, signal: { stopped: boolean }): Promise<void> =>
    new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        if (signal.stopped) {
            clearTimeout(timer);
            resolve();
        }
    });

type Entry = Extract<AttachFrame, { kind: "patch" | "fact" }>;

/** The cards a run is parked on, each answered once: by the reply route, or by the recording's own answer come due. */
class Parks {
    readonly #waiting = new Map<string, (reply: AgentReply | undefined) => void>();

    // The park IS the turn waiting on the user.
    wait(requestId: string, answer: Beat[`answer`]): Promise<AgentReply | undefined> {
        return new Promise((resolve) => {
            this.#waiting.set(requestId, resolve);
            if (answer !== undefined) {
                setTimeout(() => this.settle(requestId, answer.reply), answer.after);
            }
        });
    }

    settle(requestId: string, reply: AgentReply | undefined): void {
        const waiter = this.#waiting.get(requestId);
        this.#waiting.delete(requestId);
        waiter?.(reply);
    }

    /** A stopped run lets every park go unanswered. */
    drop(): void {
        for (const requestId of this.#waiting.keys()) {
            this.settle(requestId, undefined);
        }
    }
}

// How many of a script's first beats are due at once: the run holds them from its first frame (an attach's head), so a
// line the landing page's poster already shows is drawn whole rather than typed again.
const dueAtOnce = (beats: readonly Beat[]): number => {
    const index = beats.findIndex((beat) => beat.after > 0 || beat.park !== undefined);
    return index === -1 ? beats.length : index;
};

// Plays a script beat by beat, parking where it asks; a reply its park's `instead` has other words for swaps the rest of
// the script for those. Whether it reached the end: false for a run stopped on the way.
const play = async (beats: readonly Beat[], publish: (event: AgentEvent) => void, parks: Parks, signal: { stopped: boolean }): Promise<boolean> => {
    let queue = beats;
    for (let beat = queue[0]; beat !== undefined; beat = queue[0]) {
        queue = queue.slice(1);
        // a recorded stream is sequential by definition
        await wait(atOnce ? 0 : beat.after, signal);
        if (signal.stopped) {
            return false;
        }
        publish(beat.event);
        if (beat.park === undefined) {
            continue;
        }
        const reply = await parks.wait(beat.park, beat.answer);
        if (signal.stopped) {
            return false;
        }
        publish({ kind: `resolved`, requestId: beat.park, ...(reply === undefined ? {} : { reply }) });
        queue = beat.instead?.(reply) ?? queue;
    }
    return true;
};

// Entries are numbered as the daemon numbers them: 1-based `seq`.
/** Build a run from a beat script; `watch` hears every event it plays, as the daemon's registry does. */
export const createRun = (conversationId: string, prompt: string, beats: readonly Beat[], now: number, watch?: (event: AgentEvent) => void, messageId?: string): Run => {
    const parks = new Parks();
    const signal = { stopped: false };
    const fold = new TranscriptFold(prompt.length > 0 ? [userRow(prompt, now, [], messageId)] : [], () => Date.now());
    // Facts replayed to every attach, so a late-joining window still learns model and spend.
    const facts: Entry[] = [];
    let seq = 0;
    const sinks = new Set<StreamSink<AttachFrame>>();
    let ended = false;
    const id = runIdOf(conversationId);
    // A script that names the moment its request leaves is being prepared until then; one that names none has left.
    let unsent = beats.some(({ event }) => event.kind === `sent`);

    const deliver = (entry: Entry): void => {
        for (const sink of sinks) {
            if (sink.closed) {
                sinks.delete(sink);
                continue;
            }
            sink.emit(entry);
        }
    };

    const publish = (event: AgentEvent): void => {
        watch?.(event);
        unsent &&= event.kind !== `sent`;
        for (const patch of fold.apply(event)) {
            deliver({ kind: `patch`, seq: ++seq, patch });
        }
        if (isTurnFact(event)) {
            const entry: Entry = { kind: `fact`, seq: ++seq, fact: event };
            facts.push(entry);
            deliver(entry);
        }
    };

    const finish = (ending: `settled` | `stopped` | `unsent`): void => {
        for (const patch of fold.finish(ending)) {
            deliver({ kind: `patch`, seq: ++seq, patch });
        }
        if (ending === `unsent`) {
            publish({ kind: `unsent` });
        }
        ended = true;
        for (const sink of sinks) {
            if (!sink.closed) {
                sink.emit({ kind: `end` });
                sink.close();
            }
        }
        sinks.clear();
    };

    const due = dueAtOnce(beats);
    for (const beat of beats.slice(0, due)) {
        publish(beat.event);
    }
    // Runs once, from creation, not per attach, or each consumer would replay its own copy.
    void play(beats.slice(due), publish, parks, signal).then((played) => {
        if (played) {
            finish(`settled`);
        }
    });

    return {
        id,
        conversationId,
        prompt,
        messageId,
        startedAt: now,
        resolve: (requestId, reply) => parks.settle(requestId, reply),
        stop: () => {
            signal.stopped = true;
            parks.drop();
            finish(unsent ? `unsent` : `stopped`);
        },
        unsent: () => unsent && !ended,
        attach: (sink) => {
            // Head carries the story so far; facts replay next, then live entries. Each row is stamped with the run that
            // made it, as the daemon stamps them (turn-runs.ts `rows`): it is how the chat finds this run's rows on a
            // re-attach and draws the head over them. Unstamped, every re-attach (the client's 30 s silence watchdog
            // re-attaches a run parked on its plan) landed below them, and the hero's chat told its prompt again each time.
            const rows: TranscriptRow[] = fold.rows.map((row) => ({ ...structuredClone(row), run: id }));
            sink.emit({ kind: `attached`, run: id, startedAt: now, seq, rows, ...(unsent && !ended ? { unsent: true } : {}) });
            for (const fact of facts) {
                sink.emit(fact);
            }
            if (ended) {
                sink.emit({ kind: `end` });
                sink.close();
                return;
            }
            sinks.add(sink);
        },
    };
};

// A quiet recording (mode.ts `demoQuiet`) plays the same turn without the plugin's two pieces of chrome: its status line
// beside the composer and its warning in the transcript, both about a live key the turn never touches.
const plain = (beats: Beat[]): Beat[] =>
    demoQuiet() ? beats.filter(({ event }) => event.kind !== `agent_status` && event.kind !== `agent_notice`) : beats;

// The landing page's hero opens on the plan already waiting for a yes: every beat up to the plan is due at once, so the
// live frame's first view is the poster's (the `hero-home` shot) and Approve is the first thing a visitor can press.
// Played out, the frame swapped a finished plan for a chat three seconds short of one.
const openOnPlan = (beats: readonly Beat[]): Beat[] => {
    const plan = beats.findIndex((beat) => beat.park !== undefined);
    return beats.map((beat, index) => (index <= plan ? { ...beat, after: 0 } : beat));
};

// Which script a featured conversation plays is the conversation's own: the desk's id names the desk's run.
export const featuredRun = (conversationId: string, now: number, watch?: (event: AgentEvent) => void): Run =>
    conversationId === DESK_FEATURED_ID
        ? createRun(conversationId, `Rewrite the October newsletter for the autumn sale. Shorter, and the 20% off has to be the first thing people read.`, plain(DESK_FEATURED), now, watch)
        : createRun(
              conversationId,
              `Add Stripe checkout to the pricing page: the CTA is already there, it just throws.`,
              demoMode.id === `hero` ? openOnPlan(plain(FEATURED)) : plain(FEATURED),
              now,
              watch,
          );

export const visitorRun = (conversationId: string, prompt: string, now: number, watch?: (event: AgentEvent) => void, messageId?: string): Run =>
    createRun(conversationId, prompt, replyScript(prompt), now, watch, messageId);
