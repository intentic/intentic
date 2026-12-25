import { GateVerdictSchema } from "@intentic/sandbox-contract/schemas/workflows";
import { WAIT_DEFAULT_S } from "@intentic/gate";
import {
    annotationOf,
    defaultRequest,
    type Door,
    outputLines,
    parseInputs,
    runAnnotationOf,
    runOutputLines,
    stepExitOf,
} from "./action.js";

const GATE_URL = "https://box.example/workflows/wf/gate?token=t";
const FIRE_URL = "https://box.example/automations/nightly/fire?token=t";

test("a gate URL and nothing else is a call with the defaults", () => {
    const parsed = parseInputs({ INPUT_URL: GATE_URL });
    expect(parsed).toEqual({
        kind: "inputs",
        inputs: { url: GATE_URL, door: "gate", request: "", waitS: WAIT_DEFAULT_S, blockedAsFailure: false, land: false },
    });
});

test("a token turns the sandbox's address into a run, with the prompt as the request", () => {
    const parsed = parseInputs({
        INPUT_URL: "https://box.example",
        INPUT_TOKEN: "ict_t",
        INPUT_PROMPT: "review the change",
        INPUT_AGENT: "codex",
        INPUT_LAND: "true",
    });
    expect(parsed).toEqual({
        kind: "inputs",
        inputs: {
            url: "https://box.example",
            door: "run",
            request: "review the change",
            waitS: WAIT_DEFAULT_S,
            blockedAsFailure: false,
            token: "ict_t",
            agent: "codex",
            land: true,
        },
    });
    expect(parseInputs({ INPUT_URL: "https://box.example", INPUT_TOKEN: "ict_t" })).toMatchObject({
        kind: "error",
        message: expect.stringContaining("prompt"),
    });
    expect(parseInputs({ INPUT_URL: "https://box.example", INPUT_TOKEN: "ict_t", INPUT_PROMPT: "go", INPUT_LAND: "yes" }).kind).toBe("error");
    expect(parseInputs({ INPUT_URL: GATE_URL, INPUT_TOKEN: "ict_t", INPUT_PROMPT: "go" })).toMatchObject({
        kind: "error",
        message: expect.stringContaining("door URL carries its own token"),
    });
    expect(parseInputs({ INPUT_URL: "https://box.example" })).toMatchObject({ kind: "error", message: expect.stringContaining("add `with: token`") });
});

test("a run's outputs and annotation follow its ending", () => {
    const done = { status: "completed" as const, conversationId: "ci-1-1", branch: "agent/ci-1-1", summary: "Fixed the flaky test" };
    expect(runOutputLines(done, "D")).toBe(
        "status<<D\ncompleted\nD\nconversation-id<<D\nci-1-1\nD\nbranch<<D\nagent/ci-1-1\nD\nsummary<<D\nFixed the flaky test\nD\n",
    );
    expect(runOutputLines({ ...done, landed: true }, "D")).toContain("landed<<D\ntrue\nD\n");
    expect(runAnnotationOf(done)).toBeUndefined();
    expect(runAnnotationOf({ ...done, status: "parked", summary: "a question" })).toBe("::warning::parked: a question");
    expect(runAnnotationOf({ ...done, status: "failed", summary: "50% done\nplan spent" })).toBe("::error::failed: 50%25 done%0Aplan spent");
});

test.each<[string, Door | undefined]>([
    [FIRE_URL, "fire"],
    // A tunnel prefix ahead of the route does not hide the door.
    ["https://tunnel.example/my-box/workflows/wf/gate?token=t", "gate"],
    ["", undefined],
    ["not a url", undefined],
    ["https://box.example/webchat/wf/message", undefined],
])("the URL's own path names the door: %s is %s", (url, door) => {
    const parsed = parseInputs({ INPUT_URL: url });
    expect(parsed.kind === "inputs" ? parsed.inputs.door : undefined).toBe(door);
});

test("wait and blocked-as land where they say, and junk in either is refused", () => {
    const parsed = parseInputs({ INPUT_URL: GATE_URL, INPUT_WAIT: "300", "INPUT_BLOCKED-AS": "failure" });
    expect(parsed.kind === "inputs" && parsed.inputs.waitS).toBe(300);
    expect(parsed.kind === "inputs" && parsed.inputs.blockedAsFailure).toBe(true);
    expect(parseInputs({ INPUT_URL: GATE_URL, INPUT_WAIT: "soon" }).kind).toBe("error");
    expect(parseInputs({ INPUT_URL: GATE_URL, INPUT_WAIT: "0" }).kind).toBe("error");
    expect(parseInputs({ INPUT_URL: GATE_URL, "INPUT_BLOCKED-AS": "neutral" }).kind).toBe("error");
});

test("the default request is the commit, the branch, and the link a reviewer would want", () => {
    const env = {
        GITHUB_SHA: "abc123",
        GITHUB_REF_NAME: "main",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "acme/app",
    };
    expect(defaultRequest(env, undefined)).toBe("commit abc123 on main — https://github.com/acme/app/commit/abc123");
    expect(defaultRequest(env, { pull_request: { html_url: "https://github.com/acme/app/pull/7" } })).toBe(
        "commit abc123 on main — https://github.com/acme/app/pull/7",
    );
    expect(defaultRequest({}, undefined)).toBe("");
});

// Parsed against the contract's schema (like gate's reader) so a field the wire shape grows can't be silently dropped.
test("outputs serialize schema-valid verdicts whole, multi-line reasons included", () => {
    const verdict = { outcome: "fail" as const, reason: "line one\nline two", runId: "run-9", value: "almost" };
    expect(GateVerdictSchema.safeParse(verdict).success).toBe(true);
    expect(outputLines(verdict, "D")).toBe("outcome<<D\nfail\nD\nreason<<D\nline one\nline two\nD\nrun-id<<D\nrun-9\nD\nvalue<<D\nalmost\nD\n");
    expect(outputLines({ outcome: "pass", reason: "r", runId: "run-1" }, "D")).not.toContain("value");
});

test("fail annotates as error, blocked follows the setting as the exit does, pass stays quiet: payload escaped", () => {
    const of = (outcome: "pass" | "fail" | "blocked", blockedAsFailure: boolean) =>
        annotationOf({ outcome, reason: "50% done\nnot yet", runId: "r" }, blockedAsFailure);
    expect(of("pass", false)).toBeUndefined();
    expect(of("fail", false)).toBe("::error::fail: 50%25 done%0Anot yet");
    expect(of("blocked", false)).toBe("::warning::blocked: 50%25 done%0Anot yet");
    expect(of("blocked", true)).toBe("::error::blocked: 50%25 done%0Anot yet");
    // The step's exit agrees with what it annotates.
    const blocked = { outcome: "blocked" as const, reason: "", runId: "r" };
    expect([stepExitOf(blocked, false), stepExitOf(blocked, true)]).toEqual([0, 1]);
});
