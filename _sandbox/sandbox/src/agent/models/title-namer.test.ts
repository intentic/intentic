import { WORKSPACE_ROOT } from "@intentic/constants";
import type { Services } from "../../composition.js";
import { unstubbed } from "@intentic/testing";
import type { Identity, Social } from "../../conversations/registry/agents-store.js";
import { conversationAfter } from "../../conversations/registry/agents-store.testing.js";
import { assertAgentExecutionContext, type AgentExecutionContext, withAgentExecution } from "../../workload/agent-execution.js";
import { rootExecutionService } from "../../workload/agent-execution.testing.js";
import { type RoleAsk, readRoleAnswer, UnusableAnswerError } from "../../engines/role-answer.js";

const ask = jest.fn<() => Promise<{ value: string }>>();
const requests: RoleAsk<unknown>[] = [];
jest.doMock("./role-model.js", () => ({
    askRoleModel: async (_services: Services, execution: AgentExecutionContext, _role: string, request: RoleAsk<unknown>) => {
        assertAgentExecutionContext(execution);
        requests.push(request);
        return { value: readRoleAnswer(request.answer, (await ask()).value) };
    },
    roleModelIsSet: async () => true,
}));
const { cleanSessionTitle, nameAgentTitle, readTitleShort, splitTitleAction } = await import("./title-namer.js");

// An answer's wrapper is stripped rather than refusing a good name over stray formatting, and the separator is
// normalised, since splitTitleAction cuts on it.
test.each([
    ["Sandbox freezes · fix", "Sandbox freezes · fix"],
    ["```\nSandbox freezes · fix\n```", "Sandbox freezes · fix"],
    [`"Sandbox freezes · fix"`, "Sandbox freezes · fix"],
    ["Session name: Sandbox freezes · fix", "Sandbox freezes · fix"],
    ["- Sandbox freezes · fix.", "Sandbox freezes · fix"],
    ["Sandbox freezes · fix\n\nThis names the work because…", "Sandbox freezes · fix"],
    ["Sandbox freezes - fix", "Sandbox freezes · fix"],
    ["Sandbox freezes•fix", "Sandbox freezes · fix"],
    ["conversation.ts titles · rewrite", "conversation.ts titles · rewrite"],
    [`"Resume with Claude" prompt · remove`, `"Resume with Claude" prompt · remove`],
    ["Auth refresh-loop", "Auth refresh-loop"],
    ["```\n```", ""],
])("the reply %j is the name %j", (reply, name) => {
    expect(cleanSessionTitle(reply)).toBe(name);
});

// What the session is actually called: the action word is stored beside the title, never displayed in it.

test("splits the action word off the displayed name", () => {
    expect(splitTitleAction("Sandbox freezes · fix")).toEqual({ title: "Sandbox freezes", action: "fix" });
    expect(splitTitleAction("Deployments Komodo · Audit")).toEqual({ title: "Deployments Komodo", action: "audit" });
    // Nothing to split: a name the model wrote without a tag stands whole, and so does a tag with no subject.
    expect(splitTitleAction("Auth refresh-loop")).toEqual({ title: "Auth refresh-loop" });
    expect(splitTitleAction("· fix")).toEqual({ title: "· fix" });
    // Only the last segment is the action; a name with its own separators keeps everything before it.
    expect(splitTitleAction("Auth · session · refresh")).toEqual({ title: "Auth · session", action: "refresh" });
});

// The line a list draws. Whatever is wrong with it costs only itself, so each of these leaves the title standing.
test.each<[string, string, ReturnType<typeof readTitleShort>]>([
    ["both sides", "Menu | descriptions, mode picker", { subject: "Menu", detail: "descriptions, mode picker" }],
    ["wrappers and a repeated category", '- "Boot timing test" | flaky. · fix', { subject: "Boot timing test", detail: "flaky" }],
    ["a subject that says enough alone", "Agent model choice |", { subject: "Agent model choice" }],
    ["a subject that says nothing alone", "Intentic |", undefined],
    ["no separator", "This names the work because it is a fix", undefined],
    ["a subject as long as a title", `${"Sandbox freezes ".repeat(3)}| slow`, undefined],
    ["a detail as long as a sentence", `Sandbox freezes | ${"while turns run ".repeat(4)}`, undefined],
    ["no subject", "| flaky", undefined],
])("the short line with %s is read", (_name, line, short) => {
    expect(readTitleShort(`Fix flaky boot timing test · fix\n\n${line}`)).toEqual(short);
});

// Titles a broken guard once let through; a card still wearing one heals.
const STOLEN = ["You've hit your session limit · resets 11:50pm (UTC)", "[tool_call: glob for pattern '**']", "claude-haiku-4-5"];

interface Held {
    readonly title: NonNullable<Social["title"]>;
    // How many turns the conversation finished before the one this pass runs at; 0 is its opening turn.
    readonly turns?: number;
    readonly identity?: Identity;
    readonly opening?: string;
    readonly mirror?: boolean;
}
const FLAKY = "fix the flaky auth tests in CI";
const DERIVED: Held = { title: { text: "Fix the auth tests", source: "derived" } };
const READ = { subject: "Test audit reviewer", detail: "batch 24" };

// What one pass wrote over the title held, the model answering `reply`.
const named = async (held: Held, prompt: string, reply?: string): Promise<unknown[][]> => {
    if (reply !== undefined) {
        ask.mockResolvedValue({ value: reply });
    }
    const setTitle = jest.fn<Services["agents"]["setTitle"]>();
    const entry = conversationAfter(held.turns ?? 0, { identity: held.identity ?? {}, social: { title: held.title, reactions: [] } });
    const services = unstubbed<Services>("services", {
        agentExecution: rootExecutionService(),
        runnerParent: held.mirror === true ? { current: { resolve: async () => ({ ok: true as const, credentials: {} }) } } : {},
        agents: unstubbed<Services["agents"]>("agents", { entry: () => entry, setTitle }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            page: async (_entry, slice) => {
                expect(slice).toEqual({ before: 1 });
                return { rows: held.opening === undefined ? [] : [{ role: "user", text: held.opening }], from: 0, more: false };
            },
        }),
    });
    await withAgentExecution(services.agentExecution, { localCwd: WORKSPACE_ROOT }, (execution) => nameAgentTitle(services, execution, "c1", prompt));
    return setTitle.mock.calls;
};

beforeEach(() => {
    ask.mockReset();
    requests.length = 0;
});

test.each<[string, Held, string, string, readonly [string, string]]>([
    ["a derived title", DERIVED, FLAKY, "Auth test flakiness · fix", ["Auth test flakiness", "fix"]],
    // A script written without spaces counts its letters, not its one spaced run.
    ["a derived title in Chinese", DERIVED, "登录页面一直闪烁，帮我修一下", "修复登录页面闪烁问题 · fix", ["修复登录页面闪烁问题", "fix"]],
    // A parent's description of its child (children.ts) keeps its words and gets only the action the board tints by:
    // renaming it is how six children of one parent all came to read "testaudit picks".
    [
        "a name an agent chose as the conversation opened",
        { title: { text: "Test audit reviewer, batch 24", source: "model" } },
        "Review the test audit, batch 24",
        "testaudit picks · audit",
        ["Test audit reviewer, batch 24", "audit"],
    ],
    // Chosen before the pass read short forms, or since its last turn: asked about once more, for that alone.
    ["a name an earlier turn left unread", { title: { text: "Test audit reviewer, batch 24", source: "model", action: "audit" }, turns: 3 }, "Continue", "testaudit picks · audit", ["Test audit reviewer, batch 24", "audit"]],
    ...STOLEN.map((text): [string, Held, string, string, readonly [string, string]] => [
        `a stored title reading ${text}`,
        { title: { text, source: "model" } },
        FLAKY,
        "Auth test flakiness · fix",
        ["Auth test flakiness", "fix"],
    ]),
])("%s is named", async (_name, held, prompt, reply, [title, action]) => {
    expect(await named(held, prompt, reply)).toEqual([["c1", title, "model", { action, short: { subject: title } }]]);
    const short = { subject: "Auth tests", detail: "flaky" };
    expect(await named(held, prompt, `${reply}\nAuth tests | flaky`)).toEqual([["c1", title, "model", { action, short }]]);
});

test("a plan's heading keeps its words and its rank, and the model shortens the heading itself", async () => {
    const heading = "Soft-delete the users table";
    const held: Held = { title: { text: heading, source: "plan" }, turns: 2, opening: "hi" };
    const reply = `Users table deletion · add\nUsers table | soft delete`;
    expect(await named(held, "Continue", reply)).toEqual([["c1", heading, "plan", { action: "add", short: { subject: "Users table", detail: "soft delete" } }]]);
    expect(requests[0]?.prompt).toContain(`shorten that name on the second line:\n${heading}\n`);
});

test("a name longer than the pass may write itself is still shortened, not refused", async () => {
    const long = "UX: keep a PC's recovery key in the Intentic phone app, by scanning it";
    const held: Held = { title: { text: long, source: "model" } };
    expect(await named(held, "Design it", `${long} · add\nPC recovery key | scanned into the phone app`)).toEqual([
        ["c1", long, "model", { action: "add", short: { subject: "PC recovery key", detail: "scanned into the phone app" } }],
    ]);
});

test("a bare title is repaired from the original request on a later turn, not from its Continue", async () => {
    const opening = "Perform an exploratory security check on Intentic. Find critical vulnerabilities.";
    const held: Held = { title: { text: "Intentic", source: "plan", action: "audit" }, turns: 4, opening };
    expect(await named(held, "Continue", "Audit Intentic for critical vulnerabilities · audit")).toHaveLength(1);
    expect(requests[0]?.prompt).toContain(`Opening user message:\n${opening}`);
    expect(requests[0]?.prompt).not.toContain("\nContinue\n");
});

test("a later substantive turn names a conversation that opened with a greeting, from both messages", async () => {
    const later = "the boot timing test is flaky on CI, find out why";
    await named({ title: { text: "hi", source: "derived" }, turns: 1, opening: "hi" }, later, "Investigate flaky boot timing test · audit");
    expect(requests[0]?.prompt).toContain(`Opening user message:\nhi\n\n${later}\n`);
});

test.each<[string, Held, string]>([
    ["a home", { ...DERIVED, identity: { home: true } }, FLAKY],
    ["a runner's mirror, which its parent names", { ...DERIVED, mirror: true }, FLAKY],
    ["a person's rename, even one reading like a stolen title", { title: { text: "claude-haiku-4-5", source: "user" }, turns: 2 }, "Continue"],
    ["a name read already", { title: { text: "Test audit reviewer, batch 24", source: "model", action: "audit", short: READ }, turns: 1 }, "and the next batch"],
    ["a name read without a category", { title: { text: "Test audit reviewer, batch 24", source: "plan", short: READ } }, "review it"],
    // Under five words, or a greeting alone: a model could not improve on the words themselves.
    ...["hi", "fix the auth tests", "Hello there, how are you doing today?", "cześć, jak się masz?", "修复错误"].map((opening): [string, Held, string] => [
        `an opener reading ${opening}`,
        { title: { text: opening, source: "derived" } },
        opening,
    ]),
])("%s asks nothing and keeps its title", async (_name, held, prompt) => {
    expect(await named(held, prompt)).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
});

test.each(["boot.test.ts · fix", "· fix", `${"Specific ".repeat(10)}test · fix`])("refuses the unusable answer %s inside the role contract", async (reply) => {
    await expect(named(DERIVED, FLAKY, reply)).rejects.toBeInstanceOf(UnusableAnswerError);
});
