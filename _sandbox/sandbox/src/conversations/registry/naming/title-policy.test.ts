import type { AgentTitleSource, Social } from "../agents-store.js";
import { automaticMayWrite, openingTitle } from "./title-policy.js";

const QUOTA = "You've hit your session limit · resets 11:50pm (UTC)";
const REFUSED = "Failed to authenticate. API Error: 401 OAuth access token has been revoked";
const named = (text: string, source: AgentTitleSource, action?: string): Social["title"] => ({ text, source, ...(action === undefined ? {} : { action }) });
const JOB = "Fix the login handler";

describe("an automatic title", () => {
    test.each<[string, Social["title"], string, AgentTitleSource, string | undefined, boolean]>([
        ["a model names what the prompt only hinted at", named("The login page throws", "derived"), JOB, "model", undefined, true],
        ["a second model reading is a sideways move", named("Fleet board broadcast", "model"), JOB, "model", undefined, false],
        ["a plan's heading outranks a model's name", named("Fleet board broadcast", "model"), JOB, "plan", undefined, true],
        ["a replan renames nothing", named("Fleet board broadcast", "plan"), JOB, "plan", undefined, false],
        ["a model never replaces a plan's heading", named("Fleet board broadcast", "plan"), JOB, "model", undefined, false],
        ["the same words may gain the work word they lacked", named(JOB, "model"), JOB, "model", "fix", true],
        ["a work word already there stays", named(JOB, "model", "audit"), JOB, "model", "fix", false],
        ["nothing replaces a person's rename, even one that reads as a failure", named(QUOTA, "user"), JOB, "plan", undefined, false],
        ["a quota refusal is no name", named("Hi", "derived"), QUOTA, "model", undefined, false],
        ["a refused sign-in is no name", named("Hi", "derived"), REFUSED, "plan", undefined, false],
        ["a model's word about itself is no name", named("Hi", "derived"), "I am Claude", "model", undefined, false],
        ["a bare file name is no name, not even to gain a work word", named("boot.test.ts", "model"), "boot.test.ts", "model", "fix", false],
        ["a stored failure sentence forfeits its rank", named(REFUSED, "model"), JOB, "model", undefined, true],
        ["a stored bare label forfeits its rank, whatever its source", named("Intentic", "plan", "audit"), JOB, "model", "fix", true],
    ])("%s", (_name, held, clean, source, action, may) => {
        expect(automaticMayWrite(held, clean, source, action)).toBe(may);
    });
});

// A head cut from the prompt is the naming pass's to replace; only a name the turn itself gave carries an agent's authority.
test.each<[Partial<Parameters<typeof openingTitle>[0]>, Social["title"]]>([
    [{ title: "My renamed draft" }, named("My renamed draft", "derived")],
    [{ title: "Test audit reviewer, batch 24", titleSource: "model" }, named("Test audit reviewer, batch 24", "model")],
    [{ title: "   ", titleSource: "model" }, named("Fix the login bug", "derived")],
    [{}, named("Fix the login bug", "derived")],
])("a conversation opened with %o is titled %o", (sent, title) => {
    expect(openingTitle({ conversationId: "c1", isolated: true, prompt: "Fix the login bug", profile: {}, ...sent })).toEqual(title);
});
