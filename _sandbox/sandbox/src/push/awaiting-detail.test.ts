import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { TranscriptFold } from "@intentic/sandbox-contract/transcript-fold";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { notifyAwaiting } from "./awaiting-detail.js";
import type { Audience } from "./push-audience.js";

/* A notification for a waiting card says who waits (the conversation's title) and on what (the card's own line), read
 * off the conversation's live run. What answers a card before it is pushed is card-push.test.ts's. */

const liveFold = (...frames: AgentEvent[]): TranscriptFold => {
    const fold = new TranscriptFold([]);
    for (const frame of frames) {
        fold.apply(frame);
    }
    return fold;
};

const permission = (requestId: string, title: string): AgentEvent => ({ kind: "permission", requestId, toolName: "Bash", title });
const question = (requestId: string, ...questions: string[]): AgentEvent => ({
    kind: "question",
    requestId,
    questions: questions.map((asked) => ({ question: asked, header: "Database", multiSelect: false, options: [{ label: "Yes", description: "Go ahead." }] })),
});
const payment = (requestId: string, url: string): AgentEvent => ({
    kind: "payment_offer",
    requestId,
    offer: {
        url,
        payTo: "0x1111111111111111111111111111111111111111",
        network: "eip155:8453",
        asset: "0x2222222222222222222222222222222222222222",
        assetName: "USDC",
        amountUsd: "0.05",
        spentTodayUsd: "1.20",
        dailyCapUsd: "5.00",
    },
});

// What each send said and to whom, `insisted` when it went out whether or not anyone was away.
const wired = () => {
    const sent: { readonly notification: PushNotification; readonly to: Audience; readonly insisted: boolean }[] = [];
    const sending = (insisted: boolean) => async (notification: PushNotification, to: Audience) => {
        sent.push({ notification, to, insisted });
        return { delivered: 1, failed: 0 };
    };
    const services: Pick<Services, "agents" | "pushSender"> = {
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id) => conversationEntry({ id, social: { title: { text: "Fix the login redirect", source: "derived" }, reactions: [] } }),
        }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", { notifyIfAway: sending(false), notify: sending(true) }),
    };
    return { services, sent };
};

const cardLines: [string, ParkKind, AgentEvent, string][] = [
    ["the first question, and how many more stand behind it", "question", question("c1", "Which database?", "Migrate now?"), "Which database? (+1 more)"],
    ["a blank question by its header", "question", question("c1", "  "), "Database"],
    ["a payment by its price and the host it goes to", "payment_offer", payment("c1", "https://api.example.com/v1/weather?city=Oslo"), "$0.05 to api.example.com"],
    ["an address that does not parse whole, never dropped", "payment_offer", payment("c1", "not a url"), "$0.05 to not a url"],
    ["a plan without a heading by its opening line", "plan", { kind: "plan", requestId: "c1", text: "\nFirst add the signer.\nThen switch reads." }, "First add the signer."],
];
test.each(cardLines)("a card is told as %s", async (_name, kind, frame, body) => {
    const { services, sent } = wired();
    await notifyAwaiting(services, { conversationId: "conv-1", kind, requestId: "c1", run: liveFold(frame) });
    expect(sent).toMatchObject([{ notification: { body, tag: "awaiting-c1", url: "/?conversation=conv-1", requireInteraction: true }, insisted: false }]);
});

// As the turn's pump does: announce the card, then fold its frame in the same step.
test("a card the turn raised is read though it folds into the run only after it was announced", async () => {
    const { services, sent } = wired();
    const fold = liveFold();
    const told = notifyAwaiting(services, { conversationId: "conv-1", kind: "question", requestId: "q1", run: fold });
    fold.apply(question("q1", "Which database?"));
    await told;
    expect(sent.map(({ notification }) => notification.body)).toEqual(["Which database?"]);
});

test("a card is read by its own id, never as a newer one of its kind beside it, and not at all once its row shows it answered", async () => {
    const { services, sent } = wired();
    const fold = liveFold(permission("p1", "Allow npm install?"), permission("p2", "Allow reading .env?"));
    await notifyAwaiting(services, { conversationId: "conv-1", kind: "permission", requestId: "p1", run: fold });
    expect(sent.map(({ notification }) => [notification.tag, notification.body])).toEqual([["awaiting-p1", "Allow npm install?"]]);

    fold.apply({ kind: "resolved", requestId: "p2", reply: { kind: "permission", requestId: "p2", decision: "everything" } });
    expect(await notifyAwaiting(services, { conversationId: "conv-1", kind: "permission", requestId: "p2", run: fold })).toMatchObject({ skipped: "answered before anyone was told" });
    expect(sent).toHaveLength(1);
});

// Tagged by the card all the same, which is the tag its withdrawal goes out under.
test("a card the run does not show is told in the kind's own words, under its own tag", async () => {
    const { services, sent } = wired();
    await notifyAwaiting(services, { conversationId: "conv-1", kind: "terminal_help", requestId: "t1", run: undefined });
    expect(sent).toMatchObject([{ notification: { body: expect.stringMatching(/./), tag: "awaiting-t1" } }]);
});

test("an insistent card is sent whether or not its person is away; with nobody in the conversation it waits on the operators", async () => {
    const { services, sent } = wired();
    await notifyAwaiting(services, { conversationId: "conv-1", kind: "permission", requestId: "p1", run: liveFold(permission("p1", "Run this on omen?")), insist: true });
    expect(sent).toMatchObject([{ insisted: true, to: { kind: "operators" } }]);
});

test("a credential card is told to the people named on it, and only them", async () => {
    const { services, sent } = wired();
    const run = liveFold({
        kind: "credential_offer",
        requestId: "k1",
        offer: { subject: "DATABASE_URL", kind: "secret", lane: "shell", approvers: ["Max@Example.com"], scope: "use" },
    });
    await notifyAwaiting(services, { conversationId: "conv-1", kind: "credential_offer", requestId: "k1", run });
    expect(sent).toMatchObject([{ to: { kind: "people", emails: ["max@example.com"] } }]);
});
