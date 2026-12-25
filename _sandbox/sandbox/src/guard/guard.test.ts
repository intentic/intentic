import { COMMAND_CLASS_LABELS } from "@intentic/sandbox-contract/policy/command-classes";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { childSpawn, commandRun, credentialRequest, outboundSend, sessionStart, startsUnder, wakeSourceOf } from "./actions.js";
import { defineGuardedAction, guard, type GuardedAction, HOLD } from "./guard.js";

test("a decide that throws, and an action nobody defined, both fail closed", () => {
    const boom = defineGuardedAction<undefined>({
        action: "test.throwing",
        decide: () => {
            throw new Error("policy store unreadable");
        },
    });
    expect(guard(boom, undefined)).toEqual({ effect: "deny", reason: expect.stringContaining("failing closed") });
    // SAFETY: the brand forbids a hand-rolled action at compile time; this is a caller outside the type system.
    const forged = { action: "test.forged", decide: () => HOLD("x") } as unknown as GuardedAction<undefined>;
    expect(guard(forged, undefined).effect).toBe("deny");
});

// Never beats a hold, which beats the countdown; only a bare countdown runs by itself.
test.each<[Parameters<typeof sessionStart.decide>[0], object]>([
    [{ source: "schedule", rule: "allow" }, { effect: "allow" }],
    [{ source: "webchat", rule: "never", requireApproval: true, holdForSeconds: 60 }, { effect: "deny" }],
    [{ source: "schedule", rule: "allow", requireApproval: true, holdForSeconds: 30 }, { effect: "hold" }],
    [{ source: "listener", rule: "ask", holdForSeconds: 30 }, { effect: "hold" }],
    [{ source: "schedule", rule: "allow", holdForSeconds: 45 }, { effect: "hold", autoRunAfterS: 45 }],
])("a session starting under %j", (input, verdict) => {
    const { reason: _reason, ...decided } = guard(sessionStart, input);
    expect<unknown>(decided).toEqual(verdict);
});

test("a stranger's source answers to outside.strangers alone, and the owner's own to work.starts by its kind", () => {
    const guardrails = guardrailsAt({ useCases: { "outside.strangers": "never" }, items: { "work.starts:schedule": "ask" } });
    expect((["webchat", "issues", "contact", "schedule", "event", "listener"] as const).map((source) => guardrails.rule(...startsUnder(source)).rule)).toEqual([
        "never",
        "never",
        "never",
        "ask",
        "allow",
        "allow",
    ]);
});

test("the owner's guardrail on an outward send: allow goes, queue and ask hold, never refuses", () => {
    expect((["allow", "queue", "ask", "never"] as const).map((rule) => guard(outboundSend, { provider: "slack", type: "message.send", rule }).effect)).toEqual(["allow", "hold", "hold", "deny"]);
});

// The card's own allow and deny are not the guardrails' to move.
test.each<[Parameters<typeof credentialRequest.decide>[0], "allow" | "hold" | "deny"]>([
    [{ rule: "ask", guardrail: "allow", passed: false, canPark: false }, "allow"],
    [{ rule: "ask", guardrail: "ask", passed: false, canPark: true }, "hold"],
    [{ rule: "ask", guardrail: "ask", passed: true, canPark: true }, "allow"],
    [{ rule: "ask", guardrail: "ask", passed: false, canPark: false }, "deny"],
    [{ rule: "deny", guardrail: "allow", passed: true, canPark: true }, "deny"],
    [{ rule: "allow", guardrail: "ask", passed: false, canPark: false }, "allow"],
])("a request through the credential gateway under %j: %s", (input, effect) => {
    expect(guard(credentialRequest, input).effect).toBe(effect);
});

// Narrow in the sandbox, which is rebuilt from its image; a computer is not, so more of what destroys is held there. A
// command that only mentions the act is held on neither.
test("the hard rule holds what nothing undoes, by where it would run", () => {
    const heldOn = (locus: "sandbox" | "device", live = true): string[] =>
        (["git.destructive", "files.destructive", "system.destructive", "container.state", "secrets.access", "package.publish", "network.outbound"] as const).filter(
            (commandClass) => guard(commandRun, { commandClass, locus, live }).effect === "hold",
        );
    expect(heldOn("sandbox")).toEqual(["system.destructive"]);
    expect(heldOn("device")).toEqual(["files.destructive", "system.destructive", "container.state"]);
    expect([...heldOn("sandbox", false), ...heldOn("device", false)]).toEqual([]);
    expect(guard(commandRun, { commandClass: "system.destructive", locus: "sandbox", live: true }).reason).toContain(COMMAND_CLASS_LABELS["system.destructive"]);
});

// A source's floor is read off its declaration, never its provider's name, and a contact's holds only where a sandbox that
// is not yet a contact can reach the trigger (2026-11-27).
test.each<[Parameters<typeof wakeSourceOf>[0], Parameters<typeof wakeSourceOf>[1], ReturnType<typeof wakeSourceOf>]>([
    [{ kind: "schedule", cron: "0 9 * * *" }, undefined, "schedule"],
    [{ kind: "event" }, "report", "event"],
    [{ kind: "workspace", event: "agent.landed" }, undefined, "workspace"],
    [{ kind: "listener", provider: "webchat" }, undefined, "listener"],
    [{ kind: "listener", provider: "acme-chat", eventType: "message" }, "visitor", "webchat"],
    [{ kind: "listener", provider: "acme-crashes" }, "report", "issues"],
    [{ kind: "listener", provider: "s2s" }, "contact", "contact"],
    [{ kind: "listener", provider: "s2s", eventType: "contact.request" }, "contact", "contact"],
    [{ kind: "listener", provider: "s2s", eventType: "message" }, "contact", "listener"],
])("%j from strangers declared %p wakes as %s", (trigger, strangers, source) => {
    expect(wakeSourceOf(trigger, strangers)).toBe(source);
});

test("only outside content holds a subagent, and then the owner's guardrail decides", () => {
    expect(guard(childSpawn, { provider: "cursor", rule: "never" }).effect).toBe("allow");
    expect((["allow", "ask", "never"] as const).map((rule) => guard(childSpawn, { provider: "claude", rule, outsideSource: "webchat" }).effect)).toEqual(["allow", "hold", "deny"]);
    // The reason is the card's whole explanation: a message from a conversation once read as a runtime with no rules, and
    // (2026-11-24) nothing named what would decide it for good while a spawn waited out a night.
    const reasonFor = (outsideSource: string): string => guard(childSpawn, { provider: "claude", rule: "ask", outsideSource }).reason;
    expect(reasonFor("agent:clear-marsh-8c46")).toContain("(a message from another conversation, `clear-marsh-8c46`)");
    expect(reasonFor("runtime:pi")).toContain("(the report of a subagent on pi, a runtime with no permission rules of its own)");
    expect(reasonFor("a fetched page")).toContain("`agents.spawnAfterOutside`");
});
