import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { type RoleAsk, readRoleAnswer } from "../../engines/role-answer.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";

// What a new topic keeps of the one it leaves: the person's standing preferences, read by the model set for summaries.

const reply = jest.fn<() => Promise<string>>();
const prompts: string[] = [];
jest.doMock("../models/role-model.js", () => ({
    askRoleModel: async (_services: Services, _execution: unknown, _role: string, ask: RoleAsk<unknown>) => {
        prompts.push(typeof ask.prompt === "string" ? ask.prompt : ask.prompt(Number.POSITIVE_INFINITY));
        return { value: readRoleAnswer(ask.answer, await reply()), choice: { model: "haiku" }, skipped: [] };
    },
    roleModelIsSet: async () => true,
}));
const { PREFERENCES_NOTE_TITLE, standingPreferences } = await import("./standing-preferences.js");

const note = (text: string) => ({ title: PREFERENCES_NOTE_TITLE, text, carries: "preferences" as const });
const TALK: TranscriptRow[] = [
    { role: "user", text: "Always answer in Polish. Now fix the parser." },
    { role: "assistant", text: "Fixed.", tools: [{ id: "t1", name: "Bash", target: "cat parser.ts", status: "completed", category: "execute", content: [{ type: "text", text: "TOOL OUTPUT" }] }] },
];
// A topic already opened with preferences of its own, read from the one before it.
const TOPIC: TranscriptRow[] = [
    { role: "user", text: "Plan the launch", run: "r1" },
    { role: "notice", text: "New topic", run: "r1", noticeCode: { code: "freshStart", params: { why: "topic", summarized: true } }, notes: [note("- Short answers.")] },
];

const keptOf = async (rows: readonly TranscriptRow[], written = true) => {
    const services = unstubbed<Services>("services", { logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }) });
    const lease = rootExecution({ localCwd: WORKSPACE_ROOT });
    try {
        return await standingPreferences(services, lease.context, { conversationId: "home-x", rows, written, signal: undefined });
    } finally {
        lease.release();
    }
};

beforeEach(() => {
    reply.mockReset();
    prompts.length = 0;
});

test("are what the model lists from what was said, without what the tools returned", async () => {
    reply.mockResolvedValue("- Answers in Polish.");
    expect(await keptOf(TALK)).toEqual({ note: note("- Answers in Polish."), model: "haiku" });
    expect(prompts[0]).toContain("Always answer in Polish.");
    expect(prompts[0]).not.toContain("TOOL OUTPUT");
});

test("are nothing where the person gave none", async () => {
    reply.mockResolvedValue("NONE");
    expect(await keptOf(TALK)).toEqual({});
});

test("build on the ones the topic being left was opened with", async () => {
    reply.mockResolvedValue("- Short answers.\n- Prices in euros.");
    await keptOf(TOPIC);
    expect(prompts[0]).toContain("- Short answers.");
});

test("stay as they stood where no model reads them, or it fails", async () => {
    expect(await keptOf(TOPIC, false)).toEqual({ note: note("- Short answers.") });
    expect(prompts).toEqual([]);
    reply.mockRejectedValue(new Error("no room"));
    expect(await keptOf(TOPIC)).toEqual({ note: note("- Short answers.") });
});
