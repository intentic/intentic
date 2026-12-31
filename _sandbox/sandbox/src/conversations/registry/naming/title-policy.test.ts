import type { AgentTitleSource, Social, TitleReading } from "../agents-store.js";
import { automaticMayWrite, openingTitle, titleOver } from "./title-policy.js";

const QUOTA = "You've hit your session limit · resets 11:50pm (UTC)";
const REFUSED = "Failed to authenticate. API Error: 401 OAuth access token has been revoked";
const named = (text: string, source: AgentTitleSource, reading: TitleReading = {}): NonNullable<Social["title"]> => ({ text, source, ...reading });
const FIX: TitleReading = { action: "fix" };
const AUDIT: TitleReading = { action: "audit" };
const SHORT: TitleReading = { short: { subject: "Login handler", detail: "throws" } };
const JOB = "Fix the login handler";

describe("an automatic title", () => {
    test.each<[string, Social["title"], string, AgentTitleSource, TitleReading, boolean]>([
        ["a model names what the prompt only hinted at", named("The login page throws", "derived"), JOB, "model", {}, true],
        ["a second model reading is a sideways move", named("Fleet board broadcast", "model"), JOB, "model", {}, false],
        ["a plan's heading outranks a model's name", named("Fleet board broadcast", "model"), JOB, "plan", {}, true],
        ["a replan renames nothing", named("Fleet board broadcast", "plan"), JOB, "plan", {}, false],
        ["a model never replaces a plan's heading", named("Fleet board broadcast", "plan"), JOB, "model", {}, false],
        ["the same words may gain the work word they lacked", named(JOB, "model"), JOB, "model", FIX, true],
        ["the same words may gain the short form they lacked, a plan's heading too", named(JOB, "plan"), JOB, "plan", { ...FIX, ...SHORT }, true],
        ["a reading already there stays", named(JOB, "model", { ...AUDIT, ...SHORT }), JOB, "model", { ...FIX, ...SHORT }, false],
        ["a short form is no way past a plan's heading", named("Fleet board broadcast", "plan"), JOB, "model", SHORT, false],
        ["nothing replaces a person's rename, even one that reads as a failure", named(QUOTA, "user"), JOB, "plan", {}, false],
        ["a quota refusal is no name", named("Hi", "derived"), QUOTA, "model", {}, false],
        ["a refused sign-in is no name", named("Hi", "derived"), REFUSED, "plan", {}, false],
        ["a model's word about itself is no name", named("Hi", "derived"), "I am Claude", "model", {}, false],
        ["a bare file name is no name, not even to gain a work word", named("boot.test.ts", "model"), "boot.test.ts", "model", FIX, false],
        ["a stored failure sentence forfeits its rank", named(REFUSED, "model"), JOB, "model", {}, true],
        ["a stored bare label forfeits its rank, whatever its source", named("Intentic", "plan", AUDIT), JOB, "model", FIX, true],
    ])("%s", (_name, held, clean, source, reading, may) => {
        expect(automaticMayWrite(held, clean, source, reading)).toBe(may);
    });
});

test.each<[string, Social["title"], AgentTitleSource, TitleReading, NonNullable<Social["title"]>]>([
    ["the same name gains what it lacked and keeps what it had", named(JOB, "model", AUDIT), "model", { ...FIX, ...SHORT }, named(JOB, "model", { ...AUDIT, ...SHORT })],
    ["new words lose what was read in the old ones", named("The login page throws", "model", { ...FIX, ...SHORT }), "plan", {}, named(JOB, "plan")],
    ["a person writing the same words makes them their own", named(JOB, "model", { ...FIX, ...SHORT }), "user", {}, named(JOB, "user")],
])("%s", (_name, held, source, reading, title) => {
    expect(titleOver(held, JOB, source, reading)).toEqual(title);
});

// A head cut from the prompt is the naming pass's to replace; only a name the turn itself gave carries an agent's authority.
test.each<[Partial<Parameters<typeof openingTitle>[0]>, NonNullable<Social["title"]>]>([
    [{ title: "My renamed draft" }, named("My renamed draft", "derived")],
    [{ title: "Test audit reviewer, batch 24", titleSource: "model" }, named("Test audit reviewer, batch 24", "model")],
    [{ title: "   ", titleSource: "model" }, named("Fix the login bug", "derived")],
    [{}, named("Fix the login bug", "derived")],
])("a conversation opened with %o is titled %o", (sent, title) => {
    expect(openingTitle({ conversationId: "c1", isolated: true, prompt: "Fix the login bug", profile: {}, ...sent })).toEqual(title);
});
