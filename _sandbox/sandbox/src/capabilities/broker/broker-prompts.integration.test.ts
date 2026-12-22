import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { ASKED_IN, type AskHarness, askHarness, OWNER, personGateCases, raisedCard } from "../../guard/person-gate.testing.js";
import { permissionAnswered } from "../../conversations/asks/ask-calls.js";
import { revokeGrant, standingGrants } from "../../needs/standing-grants.js";
import { standingDeps } from "../../needs/standing-grants.testing.js";
import { type ConversationGrants, fileConversationGrants } from "../../roles/conversation-grants.js";
import { createCredentialGrants } from "../../secrets/credential-grants.js";
import { opt } from "../../opt.js";
import { createRulePrompts } from "./broker-prompts.js";
import type { RuleAsk } from "./broker-gateway.js";

// The credential gateway's `ask` card over real needs and a real grants file. A pass is a person's yes
// like any other: kept on disk, read again after a restart, listed where it can be taken back, and gone when it is.

const grantsFile = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), "broker-prompts-")), "conversation-grants.json");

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
const prompts = (grants: ConversationGrants) => {
    const h = askHarness({
        answered: (need, outcome) => permissionAnswered(unstubbed<Parameters<typeof permissionAnswered>[0]>("services", { conversationGrants: grants }), need.subject, outcome, need.conversationId),
    });
    return { prompts: createRulePrompts({ asks: h.deps, grants, warn: () => {} }), h };
};

const answer = async (h: AskHarness, decision: "once" | "always"): Promise<void> =>
    expect(await h.reply({ kind: "permission", requestId: (await raisedCard(h)).requestId, decision })).toBe("settled");

// The mirror the gateway reads is filled from the file as the prompts are made, and again when a grant changes.
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 20; tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
};

test("an 'allow requests like this' survives a restart, is listed, and taken back on the Allowed list", async () => {
    const path = await grantsFile();
    const first = prompts(fileConversationGrants(path));
    const pending = first.prompts.ask(asked());
    await answer(first.h, "always");
    expect(await pending).toEqual({ allow: true, approvedBy: OWNER });
    expect(first.prompts.passed(ASKED_IN, "github", RULE)).toBe(true);

    // A fresh store and fresh prompts over the same file are how a restart reads it.
    const grants = fileConversationGrants(path);
    const second = prompts(grants);
    await settle();
    expect(second.prompts.passed(ASKED_IN, "github", RULE)).toBe(true);
    expect(second.prompts.passed("conv-2", "github", RULE)).toBe(false);
    expect(second.prompts.passed(ASKED_IN, "linear", RULE)).toBe(false);

    const deps = standingDeps({ conversationGrants: grants, credentialGrants: createCredentialGrants() });
    expect((await standingGrants(deps)).conversations[0]?.rules).toEqual([
        { capability: "github", rule: RULE, said: "POST api.github.com/repos/acme/app/issues with GitHub" },
    ]);
    expect(await revokeGrant(deps, { conversationId: ASKED_IN, kind: "rule", what: RULE, capability: "github" })).toBe(true);
    await settle();
    expect(second.prompts.passed(ASKED_IN, "github", RULE)).toBe(false);
});

test("an allow-once leaves no pass behind", async () => {
    const grants = fileConversationGrants(await grantsFile());
    const { prompts: made, h } = prompts(grants);
    const pending = made.ask(asked());
    await answer(h, "once");
    expect(await pending).toEqual({ allow: true, approvedBy: OWNER });
    expect(made.passed(ASKED_IN, "github", RULE)).toBe(false);
    expect((await grants.of(ASKED_IN))?.rules ?? []).toEqual([]);
});

describe("the card", () => {
    const h = askHarness();
    beforeEach(() => h.reset());
    personGateCases({
        harness: h,
        call: async (signal) =>
            createRulePrompts({ asks: h.deps, grants: fileConversationGrants(await grantsFile()), warn: () => {} }).ask(asked(opt("signal", signal))),
        ran: (verdict) => verdict.allow,
        said: (verdict) => (verdict.allow ? "" : verdict.reason),
        standing: "any",
    });
});
