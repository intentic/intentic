import type { AccountState, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type ServiceFacts, serviceStates } from "@intentic/sandbox-contract/models/plan-pools";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import { type AccountReopened, createAccountStateLog, onAccountReopened, onReopenDue } from "./state-log.js";
import { waitFor } from "@intentic/testing/bun";

// The verdict on an account was computed on every read and logged nowhere; an agent had to call the provider's usage API
// by hand to learn a weekly pool sat at 100. One line per change, with the reading that decided it.

const NOW = 1_800_000_000_000;
const weekly = (utilization: number, extra: { rounded?: boolean } = {}): ServiceFacts["usage"] => ({
    groups: [{ id: "plan", gates: "all", windows: [{ id: "plan:7d", utilization, gates: "all", periodSeconds: 7 * 86_400, resetsAt: 1_800_100_000, ...extra }] }],
    measuredAt: NOW - 1_000,
});

const judge = (facts: readonly ServiceFacts[], refusals?: readonly ProviderRefusal[]): ReadonlyMap<string, AccountState> => serviceStates(facts, refusals, undefined, NOW);

test("writes one line per change of verdict, naming the account by its label and the pool that decided it", () => {
    const { lines, logger } = recordingLogger();
    const log = createAccountStateLog(logger, () => NOW);
    const ready = [{ account: "uuid-1", label: "rkrohmorath", usage: weekly(40) }];
    log.note("claude", ready, judge(ready), []);
    log.note("claude", ready, judge(ready), []);
    const spent = [{ account: "uuid-1", label: "rkrohmorath", usage: weekly(100) }];
    log.note("claude", spent, judge(spent), []);
    log.note("claude", spent, judge(spent), []);
    // A first sight of an account that can serve is no news; becoming spent is, once.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
        level: "info",
        message: "accounts: claude account rkrohmorath ready → spent",
        provider: "claude",
        account: "uuid-1",
        label: "rkrohmorath",
        window: "plan:7d",
        utilization: 100,
        reopensAt: new Date(1_800_100_000 * 1000).toISOString(),
    });
});

test("a rounded pool read at 100 is at the line, not spent, and a standing refusal is named as the cause", () => {
    const { lines, logger } = recordingLogger();
    const log = createAccountStateLog(logger, () => NOW);
    const atLine = [{ account: "a", usage: weekly(100, { rounded: true }) }];
    log.note("claude", atLine, judge(atLine), []);
    const refusal: ProviderRefusal = { at: NOW - 500, kind: "limit", message: "usage limit reached", account: "a" };
    log.note("claude", atLine, judge(atLine, [refusal]), [refusal]);
    expect(lines.map((line) => line["message"])).toEqual(["accounts: claude account a unseen → ready (at the line)", "accounts: claude account a ready (at the line) → spent"]);
    expect(lines[0]).toMatchObject({ rounded: true, utilization: 100 });
    expect(lines[1]).toMatchObject({ refusal: { kind: "limit", message: "usage limit reached" } });
});

test("judgements scoped to different models are tracked apart", () => {
    const { lines, logger } = recordingLogger();
    const log = createAccountStateLog(logger, () => NOW);
    const facts = [{ account: "a", usage: weekly(100) }];
    log.note("claude", facts, judge(facts), []);
    log.note("claude", facts, serviceStates(facts, [], { id: "claude-opus-5-5" }, NOW), [], { id: "claude-opus-5-5" });
    expect(lines.map((line) => line["model"])).toEqual([undefined, "claude-opus-5-5"]);
});

test("a model-scoped transition does not blame a standing limit refusal from another model family", () => {
    const { lines, logger } = recordingLogger();
    const log = createAccountStateLog(logger, () => NOW);
    const usage: ServiceFacts["usage"] = {
        groups: [
            { id: "gemini", gates: { models: ["gemini"] }, windows: [{ id: "gemini:7d", utilization: 100, gates: { models: ["gemini"] }, resetsAt: 1_800_100_000 }] },
            { id: "3p", gates: { models: ["claude", "gpt"] }, windows: [{ id: "3p:7d", utilization: 0, gates: { models: ["claude", "gpt"] } }] },
        ],
        measuredAt: NOW - 1_000,
    };
    const opusRefusal: ProviderRefusal = {
        at: NOW - 500,
        kind: "limit",
        account: "a",
        model: "claude-opus-5-5-high",
        resetsAt: Math.floor(NOW / 1000) + 18_000,
        message: "5-hour third-party usage limit reached.",
    };
    const facts = [{ account: "a", usage }];
    log.note("gemini", facts, serviceStates(facts, [opusRefusal], { id: "gemini-4-neon" }, NOW), [opusRefusal], { id: "gemini-4-neon" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty("refusal");
});

// 2026-10-17: the second Claude account came back and only this log said so; a waiting parent hears it now.
test("an account coming back to ready from spent is announced, once, to whoever listens", () => {
    const { logger } = recordingLogger();
    const log = createAccountStateLog(logger, () => NOW);
    const heard: AccountReopened[] = [];
    const stop = onAccountReopened((event) => heard.push(event));
    const spent = [{ account: "uuid-1", label: "work", usage: weekly(100) }];
    const ready = [{ account: "uuid-1", label: "work", usage: weekly(30) }];
    log.note("claude", spent, judge(spent), []);
    log.note("claude", ready, judge(ready), []);
    log.note("claude", ready, judge(ready), []);
    stop();
    expect(heard).toEqual([{ provider: "claude", account: "uuid-1", label: "work", from: "spent" }]);
});

// A spent pool that names its reopen is judged again at it, rather than at whichever page load or refresh comes next
// (2026-10-20); a judgement that finds nothing ahead any more takes the timer back.
test("a provider is asked to be judged again at the soonest reopen its accounts name, and not once nothing is ahead", async () => {
    const { logger } = recordingLogger();
    const log = createAccountStateLog(logger);
    const due: string[] = [];
    const unhear = onReopenDue((provider) => due.push(provider));
    try {
        const facts = [{ account: "a" }, { account: "b" }];
        const soon = Math.ceil(Date.now() / 1000) + 1;
        log.note("claude", facts, new Map<string, AccountState>([["a", { kind: "spent", reopensAt: soon }], ["b", { kind: "spent", reopensAt: soon + 3_600 }]]), []);
        log.note("codex", facts, new Map<string, AccountState>([["a", { kind: "blocked", fix: "wait", reason: "cooling", until: soon }]]), []);
        log.note("codex", facts, new Map<string, AccountState>([["a", { kind: "ready", room: 50 }]]), []);
        await waitFor(() => expect(due).toEqual(["claude"]), { timeout: 4_000, interval: 20 });
    } finally {
        unhear();
    }
});
