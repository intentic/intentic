import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import type { BoardWhy } from "@intentic/sandbox-contract/schemas/agent-board";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { ToldNews } from "../conversations/news/news-desk.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { pushNews } from "./news-push.js";
import type { Ending, PushTerms } from "./pace/pace.js";
import type { Audience } from "./push-audience.js";

/* WHAT A PHONE SAYS OF THE FLEET'S NEWS, and what it leaves to whoever says it already. */

const ADA = "ada@example.com";
const pushed = async (news: Pick<ToldNews, "kind" | "turn"> & Partial<Pick<ToldNews, "awaited" | "tell">> & { readonly card?: Partial<AgentSummary> }, entry: Partial<PersistedAgent> = {}) => {
    const id = news.card?.id ?? "c1";
    const held = conversationEntry({ id, identity: { startedBy: ADA }, social: { owner: { email: ADA, since: 1 }, reactions: [] }, answeredAt: 1_000, ...entry });
    const card: AgentSummary = { id, status: "idle", attention: NO_ATTENTION, provider: "claude", harness: "native", updatedAt: 1_000, title: "Tidy the caches", ...news.card };
    const pushes: { readonly notification: PushNotification; readonly to: Audience; readonly as: string; readonly terms?: PushTerms | undefined; readonly ending?: Ending | undefined }[] = [];
    await pushNews(
        {
            agents: { entry: (asked) => (asked === id ? held : undefined) },
            pushSender: {
                notifyIfAway: async (notification, to, terms) => {
                    pushes.push({ notification, to, as: terms?.weight ?? "ask", terms });
                    return { delivered: 1, failed: 0 };
                },
                ended: async (ending, to) => {
                    pushes.push({ notification: ending.words, to, as: "ended", ending });
                },
            },
            roster: async () => ({ callerOf: (email) => ({ email, tier: "owner" }) }),
        },
        { awaited: true, tell: [], ...news, card },
    );
    return pushes;
};
const sent = async (...told: Parameters<typeof pushed>) =>
    (await pushed(...told)).map(({ notification: { title, body }, to }) => ({ title, body, to: to.kind === "people" ? to.emails : to.kind }));
const turn = (over: Partial<NonNullable<ToldNews["turn"]>> = {}): NonNullable<ToldNews["turn"]> => ({ conversationId: "c1", prompt: "Tidy up", outcome: { ok: true }, ...over });
const asks = (why: BoardWhy, over: Partial<AgentSummary> = {}) => ({ kind: "asks" as const, turn: undefined, card: { board: { lane: "attention" as const, why }, ...over } });

test("an ending is said in its message's words, else its title's, to whoever has not opened it", async () => {
    expect(await sent({ kind: "finished", turn: turn() })).toEqual([{ title: "Turn finished", body: "Tidy up", to: [ADA] }]);
    expect(await sent({ kind: "finished", turn: undefined })).toEqual([{ title: "Turn finished", body: "Tidy the caches", to: [ADA] }]);
    expect(await sent({ kind: "finished", turn: turn() }, { social: { owner: { email: ADA, since: 1 }, reactions: [], seenAt: 1_500 } })).toMatchObject([{ to: [] }]);
});

test("an assistant is told of in its own words", async () => {
    const home = { card: { id: homeConversationId(ADA) } };
    expect(await sent({ ...home, kind: "finished", turn: turn({ closing: "**Twenty minutes** of videos.\n\n- Want a break?" }) })).toEqual([
        { title: "Your assistant", body: "Twenty minutes of videos. Want a break?", to: [ADA] },
    ]);
    expect(await sent({ ...home, kind: "finished", turn: turn({ closing: "" }) })).toMatchObject([{ title: "Turn finished", body: "Tidy up" }]);
});

test("an ask says why it waits, and one that pushes itself is not said twice", async () => {
    expect(await sent({ ...asks("limit"), turn: turn({ outcome: { ok: false, error: "out of allowance" } }) })).toEqual([{ title: "Turn failed", body: "out of allowance", to: [ADA] }]);
    expect(await sent(asks("interrupted", { failure: "The sandbox restarted" }))).toMatchObject([{ title: "Turn failed", body: "The sandbox restarted" }]);
    expect(await sent(asks("conflict"))).toMatchObject([{ title: "Tidy the caches: its changes could not land", to: [ADA] }]);
    expect(await sent(asks("leftOpen", { title: undefined }))).toMatchObject([{ title: "Something was left for you" }]);
    for (const itself of ["question", "plan", "permission", "need", "credential", "capability", "waitingOn"] as const) {
        expect(await sent(asks(itself))).toEqual([]);
    }
});

test("an automation's failed run is told by what runs it, unless a person joined it", async () => {
    const origin = { automationId: "nightly", provider: "schedule" };
    expect(await sent(asks("error", { origin }))).toEqual([]);
    expect(await sent(asks("error", { origin }), { typed: "steered" })).toHaveLength(1);
});

test("an ending is weighed against what else is running, an assistant's words are not", async () => {
    expect(await pushed({ kind: "finished", turn: turn(), awaited: false })).toMatchObject([{ as: "ended", ending: { id: "c1", awaited: false, tell: [], said: false } }]);
    expect(await pushed({ kind: "finished", turn: turn({ closing: "Done." }), card: { id: homeConversationId(ADA) } })).toMatchObject([{ as: "ended", ending: { said: true } }]);
});

test("somebody who asked to be told of this ending is told, though they had no part in it", async () => {
    const [push] = await pushed({ kind: "finished", turn: turn(), tell: ["sam@example.com"] });
    expect(push).toMatchObject({ to: { emails: [ADA, "sam@example.com"] }, ending: { tell: ["sam@example.com"] } });
});

test("an ask held for somebody who just left is dropped once it no longer waits", async () => {
    const [waits] = await pushed(asks("conflict"), { news: { asks: { at: 1_000 } } });
    const [over] = await pushed(asks("conflict"), { news: {} });
    expect([waits?.terms?.still?.(), over?.terms?.still?.()]).toEqual([true, false]);
});
