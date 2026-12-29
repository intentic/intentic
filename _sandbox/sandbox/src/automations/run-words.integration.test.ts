import type { AutomationRun } from "@intentic/sandbox-contract/schemas/automations";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { answering, automationDaemon } from "./automation-daemon.testing.js";
import { catchUpRunWords, keepRunWords } from "./run-words.js";

// What each run came to, over the real ledger and the real turn engine.

const saying = (...said: readonly string[]) => answering([], [...said.map((text) => ({ kind: "delta" as const, text })), { kind: "done" }]);
const wake = (id: string, extra: Partial<PersistedAgent> = {}): PersistedAgent =>
    conversationEntry({ id, identity: { origin: { automationId: "grow", provider: "watch" } }, ...extra });

const daemonWith = (registry: readonly PersistedAgent[], lastSaid: (id: string) => string | undefined = () => undefined) => {
    const daemon = automationDaemon({
        registry,
        over: { transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [], append: async () => {}, lastSaid: async ({ id }) => lastSaid(id) }) },
    });
    return { ...daemon, runs: async (id = "grow") => (await daemon.get(id)).runs, record: (run: AutomationRun) => daemon.services.automations.recordRun("grow", run) };
};

test("a wake's run keeps the opening of what its agent closed on; one whose agent said nothing keeps none", async () => {
    const daemon = daemonWith([]);
    await daemon.save("grow");
    await daemon.fire("grow", {}, saying("Published nothing; followed 2 accounts.\n\nDetails: none."));
    expect(await daemon.lastRun("grow")).toMatchObject({ outcome: "completed", said: "Published nothing; followed 2 accounts." });
    await daemon.fire("grow");
    expect((await daemon.lastRun("grow"))?.said).toBeUndefined();
});

describe("a later turn of the wake's conversation", () => {
    const settled = { conversationId: "a-grow-1", closing: "Followed 3 accounts.", failure: undefined };

    test("ends the run the sandbox had carried on", async () => {
        const daemon = daemonWith([wake("a-grow-1")]);
        await daemon.save("grow");
        await daemon.record({ at: 1, outcome: "completed", said: "An earlier run.", conversationId: "a-grow-0" });
        await daemon.record({ at: 2, outcome: "carried", detail: "Connection error. Goes again now.", conversationId: "a-grow-1" });
        await keepRunWords(daemon.services, settled);
        expect(await daemon.runs()).toEqual([
            { at: 2, outcome: "completed", said: "Followed 3 accounts.", conversationId: "a-grow-1" },
            { at: 1, outcome: "completed", said: "An earlier run.", conversationId: "a-grow-0" },
        ]);
    });

    test("is news of a completed run only where it did something, and never where a person asked, it failed or it was stopped", async () => {
        const daemon = daemonWith([wake("a-grow-1")]);
        await daemon.save("grow");
        await daemon.record({ at: 1, outcome: "completed", said: "Waiting for the writer.", conversationId: "a-grow-1" });
        const said = async (): Promise<string | undefined> => (await daemon.runs())[0]?.said;
        await keepRunWords(daemon.services, { ...settled, closing: "That report came late; nothing left to do." });
        await keepRunWords(daemon.services, { ...settled, worked: true, said: "why those three?" });
        await keepRunWords(daemon.services, { ...settled, worked: true, failure: "no credits" });
        await keepRunWords(daemon.services, { ...settled, worked: true, stopped: true });
        expect(await said()).toBe("Waiting for the writer.");
        await keepRunWords(daemon.services, { ...settled, worked: true });
        expect(await said()).toBe("Followed 3 accounts.");
    });

    test("on a thread is the next message's run, which records its own", async () => {
        const daemon = daemonWith([wake("a-grow-1", { identity: { origin: { automationId: "grow", provider: "discord", channelId: "c-1" } } })]);
        await daemon.save("grow");
        await daemon.record({ at: 1, outcome: "completed", said: "Answered Ann.", conversationId: "a-grow-1" });
        await keepRunWords(daemon.services, { ...settled, worked: true });
        expect((await daemon.runs())[0]?.said).toBe("Answered Ann.");
    });
});

test("past runs are told what they came to once, but for one a person wrote to since or that is off the record", async () => {
    const read: string[] = [];
    const daemon = daemonWith([wake("a-grow-1"), wake("a-grow-2", { typed: "sent" })], (id) => {
        read.push(id);
        return `${id} followed nobody.`;
    });
    await daemon.save("grow");
    await daemon.record({ at: 1, outcome: "completed", conversationId: "a-grow-1" });
    await daemon.record({ at: 2, outcome: "completed", conversationId: "a-grow-2" });
    await daemon.record({ at: 3, outcome: "completed", conversationId: "a-grow-gone" });
    await daemon.record({ at: 4, outcome: "skipped", detail: "nothing due" });
    await catchUpRunWords(daemon.services);
    await catchUpRunWords(daemon.services);
    expect((await daemon.runs()).map((run) => run.said)).toEqual([undefined, undefined, undefined, "a-grow-1 followed nobody."]);
    expect(read).toEqual(["a-grow-1"]);
});
