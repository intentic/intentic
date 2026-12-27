import { unstubbed } from "@intentic/testing";
import { ASKED_IN, type AskHarness, askHarness, OWNER, personGateCases, raisedCard } from "../../guard/person-gate.testing.js";
import { permissionAnswered } from "../../conversations/asks/ask-calls.js";
import { type Grants, grantId, memoryGrants } from "../../grants/grants.js";
import { opt } from "../../opt.js";
import { createRulePrompts } from "./broker-prompts.js";
import type { RuleAsk } from "./broker-gateway.js";

// The credential gateway's `ask` card over real needs. A pass is a person's yes like any other: kept in the one ledger
// (grants/grants.ts, whose own suite restarts it), and gone when it is taken back.

const RULE = '{"action":"ask","method":"POST","path":"/repos/*/issues"}';

const asked = (over: Partial<RuleAsk> = {}): RuleAsk => ({
    capability: "github",
    name: "GitHub",
    rule: RULE,
    why: undefined,
    method: "POST",
    target: "api.github.com/repos/acme/app/issues",
    conversationId: ASKED_IN,
    signal: new AbortController().signal,
    ...over,
});

// The prompts, and the harness an answer reaches `grants` through, as the daemon keeps a lasting yes.
const prompts = (grants: Grants) => {
    const h = askHarness({
        answered: (need, outcome) => permissionAnswered(unstubbed<Parameters<typeof permissionAnswered>[0]>("services", { grants }), need.subject, outcome, need.conversationId),
    });
    return { prompts: createRulePrompts({ asks: h.deps, grants }), h };
};

const answer = async (h: AskHarness, decision: "once" | "always"): Promise<void> =>
    expect(await h.reply({ kind: "permission", requestId: (await raisedCard(h)).requestId, decision })).toBe("settled");

const KEPT = { kind: "rule", conversationId: ASKED_IN, capability: "github", what: RULE } as const;

test("an 'allow requests like this' passes the next one at once, only for its own conversation and capability, until it is taken back", async () => {
    const grants = memoryGrants();
    const { prompts: made, h } = prompts(grants);
    const pending = made.ask(asked());
    await answer(h, "always");
    expect(await pending).toEqual({ allow: true, approvedBy: OWNER });
    expect(made.passed(ASKED_IN, "github", RULE)).toBe(true);
    expect(made.passed("conv-2", "github", RULE)).toBe(false);
    expect(made.passed(ASKED_IN, "linear", RULE)).toBe(false);
    // In the words the card asked with, for the list it is taken back from.
    expect(grants.held(KEPT)).toMatchObject({ said: "POST api.github.com/repos/acme/app/issues with GitHub", by: OWNER });

    await grants.revoke(grantId(KEPT));
    expect(made.passed(ASKED_IN, "github", RULE)).toBe(false);
});

test("an allow-once leaves no pass behind", async () => {
    const grants = memoryGrants();
    const { prompts: made, h } = prompts(grants);
    const pending = made.ask(asked());
    await answer(h, "once");
    expect(await pending).toEqual({ allow: true, approvedBy: OWNER });
    expect(made.passed(ASKED_IN, "github", RULE)).toBe(false);
    expect((await grants.read()).grants).toEqual([]);
});

describe("the card", () => {
    const h = askHarness();
    beforeEach(() => h.reset());
    personGateCases({
        harness: h,
        call: (signal) => createRulePrompts({ asks: h.deps, grants: memoryGrants() }).ask(asked(opt("signal", signal))),
        ran: (verdict) => verdict.allow,
        said: (verdict) => (verdict.allow ? "" : verdict.reason),
        standing: "any",
    });
});
