import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { childActor } from "../auth/principal.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { askedAudience, type Audience, automationAudience, notifyTurnFinished, OPERATORS } from "./push-audience.js";

// A conversation's news is for the people who took part in it, as much of it as each asked for; a subagent's ending is
// the conversation it reports to's to judge; a card down a family waits on the people at its top.

const ADA = { email: "ada@example.com", since: 1 };
const entries = new Map<string, PersistedAgent>([
    ["home-1", conversationEntry({ id: "home-1", identity: { home: true, startedBy: "ada@example.com" }, social: { owner: ADA, reactions: [] } })],
    ["sub-a", conversationEntry({ id: "sub-a", identity: { startedBy: childActor("home-1") }, social: { owner: ADA, reactions: [] } })],
    // A review the home opened on sub-a's work hangs under sub-a and reports to the home.
    ["sub-r", conversationEntry({ id: "sub-r", identity: { startedBy: childActor("sub-a"), fresh: { of: "sub-a", kind: "review", at: 1, by: "home-1" } } })],
    // One Ada opened on it herself.
    ["ada-r", conversationEntry({ id: "ada-r", identity: { startedBy: childActor("sub-a"), fresh: { of: "sub-a", kind: "review", at: 1 } }, social: { owner: ADA, reactions: [] } })],
    // A subagent still at work under a conversation that was filed away since: nothing wakes that one.
    ["filed", { ...conversationEntry({ id: "filed", identity: { startedBy: "ada@example.com" }, social: { owner: ADA, reactions: [] } }), archivedAt: 5 }],
    ["left", conversationEntry({ id: "left", identity: { startedBy: childActor("filed") }, social: { owner: ADA, reactions: [] } })],
    [
        "chat",
        conversationEntry({
            id: "chat",
            identity: { startedBy: "bob@example.com" },
            social: {
                owner: { email: "bob@example.com", since: 1 },
                reactions: [{ emoji: "👀", email: "dan@example.com", at: 2 }],
                participants: [
                    { email: "cy@example.com", since: 2, via: "prompt" },
                    { email: "eve@example.com", since: 3, via: "answer" },
                ],
                notify: [
                    { email: "eve@example.com", level: "asks", at: 4 },
                    { email: "bob@example.com", level: "none", at: 4 },
                    { email: "fay@example.com", level: "all", at: 5 },
                ],
            },
        }),
    ],
    ["chat-child", conversationEntry({ id: "chat-child", identity: { startedBy: childActor("chat") }, social: { owner: { email: "bob@example.com", since: 1 }, reactions: [] } })],
    // Main's CI repair, as the pipelines extension opens it: its own run, named for the person it runs for.
    ["ci", conversationEntry({ id: "ci", identity: { extension: { id: "intentic.pipelines", job: "pipeline-repair" }, startedBy: "ada@example.com" }, social: { owner: ADA, reactions: [] } })],
    ["program", conversationEntry({ id: "program", identity: { startedBy: "token:deploy-bot" } })],
    ["channel", conversationEntry({ id: "channel", identity: { origin: { automationId: "chat-bridge", provider: "discord", channelId: "c1" } }, social: { owner: ADA, reactions: [] } })],
]);
const entryOf = (id: string) => entries.get(id);
const emailsOf = (audience: Audience | undefined) => (audience?.kind === "people" ? audience.emails : audience?.kind);

test("a finished turn is news to who took part and wants all of it; never to a subagent's people, a channel's, or a program's", async () => {
    const told = async (conversationId: string, outcome: { ok: boolean } = { ok: true }): Promise<Audience | undefined> => {
        let heard: Audience | undefined;
        const notifyIfAway = async (_notification: PushNotification, to: Audience) => {
            heard = to;
            return { delivered: 1, failed: 0 };
        };
        await notifyTurnFinished({ agents: { entry: entryOf }, pushSender: { notifyIfAway } }, { conversationId, prompt: "Tidy up", speaker: { kind: "person", email: "ada@example.com" }, outcome });
        return heard;
    };
    expect(emailsOf(await told("home-1"))).toEqual(["ada@example.com"]);
    // Bob turned it off, Eve asked only for what waits on her, Fay follows it without having taken part, a reaction is no
    // part. It names the conversation it is about, so the sender can drop whoever that is hidden from.
    expect(await told("chat")).toMatchObject({ emails: ["cy@example.com", "fay@example.com"], about: { startedBy: "bob@example.com", owner: { email: "bob@example.com" } } });
    for (const hers of ["ada-r", "left"]) {
        expect(emailsOf(await told(hers))).toEqual(["ada@example.com"]);
    }
    for (const quiet of ["sub-a", "sub-r", "channel", "ci", "program", "gone"]) {
        expect(await told(quiet)).toBeUndefined();
    }
    // One that failed waits on a person, as its card in Attention does.
    expect(emailsOf(await told("ci", { ok: false }))).toEqual(["ada@example.com"]);
});

test("a card waits on the people at the top of its family who did not turn it off, and on the operators when that is nobody", () => {
    expect(emailsOf(askedAudience(entryOf, "home-1"))).toEqual(["ada@example.com"]);
    expect(emailsOf(askedAudience(entryOf, "sub-r"))).toEqual(["ada@example.com"]);
    expect(emailsOf(askedAudience(entryOf, "chat-child"))).toEqual(["cy@example.com", "eve@example.com", "fay@example.com"]);
    expect(askedAudience(entryOf, "program")).toMatchObject({ kind: "operators", about: { startedBy: "token:deploy-bot" } });
});

test("a credential card waits on the people named on it, whoever took part", () => {
    expect(emailsOf(askedAudience(entryOf, "chat", ["Max@Example.com"]))).toEqual(["max@example.com"]);
});

test("an automation's notices go to whoever made it: a person, the people of the conversation that proposed it, else the operators", () => {
    expect(emailsOf(automationAudience(entryOf, "Ada@Example.com"))).toEqual(["ada@example.com"]);
    expect(emailsOf(automationAudience(entryOf, childActor("chat")))).toEqual(["cy@example.com", "fay@example.com"]);
    expect(automationAudience(entryOf, childActor("program"))).toEqual(OPERATORS);
    expect(automationAudience(entryOf, childActor("gone"))).toEqual(OPERATORS);
    expect(automationAudience(entryOf, undefined)).toEqual(OPERATORS);
});

describe("what an assistant sends its person", () => {
    const home = homeConversationId("ada@example.com");
    const spoken = async (finished: Omit<Parameters<typeof notifyTurnFinished>[1], "conversationId" | "outcome"> & { readonly outcome?: { readonly ok: boolean; readonly error?: string } }) => {
        const sent: PushNotification[] = [];
        await notifyTurnFinished(
            {
                agents: { entry: (id) => (id === home ? conversationEntry({ id: home, identity: { home: true }, social: { owner: ADA, reactions: [] } }) : undefined) },
                pushSender: {
                    notifyIfAway: async (notification) => {
                        sent.push(notification);
                        return { delivered: 1, failed: 0 };
                    },
                },
            },
            { conversationId: home, outcome: { ok: true }, ...finished },
        );
        return sent;
    };
    const signal = { prompt: "Watch fired", speaker: { kind: "sandbox", source: "automation:scrolling" } } as const;

    test("its own words, whoever it answered; nothing when it had nothing to say", async () => {
        expect(await spoken({ ...signal, closing: "**Twenty minutes** of videos.\n\n- Want a break?" })).toMatchObject([
            { title: "Your assistant", body: "Twenty minutes of videos. Want a break?" },
        ]);
        expect(await spoken({ prompt: "What is on today?", speaker: { kind: "person", email: "ada@example.com" }, closing: "Two lessons." })).toMatchObject([{ body: "Two lessons." }]);
        expect(await spoken({ ...signal, closing: "Nothing to say." })).toEqual([]);
        expect(await spoken({ ...signal, closing: "" })).toEqual([]);
    });

    test("a turn that failed says so, and a person's own that said nothing still finished", async () => {
        expect(await spoken({ ...signal, outcome: { ok: false, error: "out of allowance" } })).toMatchObject([{ title: "Turn failed" }]);
        expect(await spoken({ prompt: "Tidy up", speaker: { kind: "person", email: "ada@example.com" }, closing: "" })).toMatchObject([{ title: "Turn finished", body: "Tidy up" }]);
    });
});
