import type { AdmissionPolicy } from "@intentic/sandbox-contract/schemas/command-admission";
import { COMMAND_CLASS_LABELS } from "@intentic/sandbox-contract/policy/command-classes";
import { admissionFloorOf, childSpawn, commandRun, credentialRequest, outboundSend, secretSend, sessionStart, wakeSourceOf } from "./actions.js";
import { defineGuardedAction, guard, type GuardedAction, HOLD, isGuardedAction, listGuardedActions } from "./guard.js";

// Spelled out, not from schema defaults, so a default moving tests policy, not mechanism. Only the owner's own sources:
// what strangers start is the guardrails' `outside.strangers`.
const allowAll: AdmissionPolicy = {
    schedule: "allow",
    event: "allow",
    listener: "allow",
    workspace: "allow",
    workflow: "allow",
};

describe("guard mechanism", () => {
    test("fails closed on a throwing decide", () => {
        const boom = defineGuardedAction<undefined>({
            action: "test.throwing",
            decide: () => {
                throw new Error("policy store unreadable");
            },
        });
        const verdict = guard(boom, undefined);
        expect(verdict.effect).toBe("deny");
        expect(verdict.reason).toContain("failing closed");
    });

    test("fails closed on a hand-rolled action object: only minted values pass", () => {
        const forged = { action: "test.forged", decide: () => HOLD("x") } as unknown as GuardedAction<undefined>;
        expect(isGuardedAction(forged)).toBe(false);
        expect(guard(forged, undefined).effect).toBe("deny");
    });

    test("defining the same action twice throws: names are the catalog key", () => {
        defineGuardedAction<undefined>({ action: "test.dup", decide: () => HOLD("x") });
        expect(() => defineGuardedAction<undefined>({ action: "test.dup", decide: () => HOLD("x") })).toThrow(/already defined/);
    });

    test("the catalog carries the shipped actions", () => {
        const actions = listGuardedActions();
        for (const expected of ["session.start", "outbound.send", "command.run", "credential.use", "secret.send", "credential.request"]) {
            expect(actions, `catalog is missing "${expected}"`).toContain(expected);
        }
    });
});

describe("session.start", () => {
    test("an allow floor admits every source", () => {
        for (const source of ["schedule", "event", "listener", "webchat", "workspace", "workflow"] as const) {
            expect(guard(sessionStart, { source, floor: "allow" }).effect).toBe("allow");
        }
    });

    test("a floor deny refuses, and beats every weaker signal", () => {
        const verdict = guard(sessionStart, { source: "webchat", floor: "deny", holdForSeconds: 60 });
        expect(verdict).toEqual({ effect: "deny", reason: "webchat sessions are refused by the owner's guardrails" });
    });

    test("requireApproval holds with no auto-run, even when a countdown is also configured", () => {
        const verdict = guard(sessionStart, { source: "schedule", floor: "allow", requireApproval: true, holdForSeconds: 30 });
        expect(verdict).toMatchObject({ effect: "hold" });
        expect(verdict).not.toHaveProperty("autoRunAfterS");
    });

    test("a floor hold is 'ask me': no auto-run countdown either", () => {
        const verdict = guard(sessionStart, { source: "listener", floor: "hold", holdForSeconds: 30 });
        expect(verdict).toEqual({ effect: "hold", reason: "listener sessions are held for approval by the admission policy" });
    });

    test("a pure countdown hold carries its auto-run window", () => {
        const verdict = guard(sessionStart, { source: "schedule", floor: "allow", holdForSeconds: 45 });
        expect(verdict).toMatchObject({ effect: "hold", autoRunAfterS: 45 });
    });
});

// A stranger's source (a website visitor, an issue reporter, a sandbox asking to be a contact) answers to the owner's
// guardrail for `outside.strangers`, never to settings.json, which an agent can write; the owner's own sources keep their
// `admission` key, which only ever holds back more than the guardrails' allow.
describe("admissionFloorOf", () => {
    const denyAll: AdmissionPolicy = { ...allowAll, event: "deny", listener: "deny", workspace: "deny", schedule: "hold" };

    test("a stranger's source follows the guardrail: allow, ask is a hold, never a refusal, whatever settings.json says", () => {
        for (const source of ["webchat", "issues", "contact"] as const) {
            expect(admissionFloorOf(source, denyAll, "allow")).toBe("allow");
            expect(admissionFloorOf(source, allowAll, "ask")).toBe("hold");
            expect(admissionFloorOf(source, allowAll, "never")).toBe("deny");
        }
    });

    test("the owner's own sources read their admission key, and the guardrail does not move them", () => {
        expect(admissionFloorOf("schedule", denyAll, "allow")).toBe("hold");
        expect(admissionFloorOf("listener", allowAll, "never")).toBe("allow");
    });
});

describe("outbound.send", () => {
    test("the resolved guardrail decides: allow goes, queue and ask hold, never refuses", () => {
        expect(guard(outboundSend, { provider: "discord", type: "message.send", rule: "allow" }).effect).toBe("allow");
        expect(guard(outboundSend, { provider: "slack", type: "message.send", rule: "queue" })).toEqual({
            effect: "hold",
            reason: "slack message.send is queued for the owner's approval",
        });
        expect(guard(outboundSend, { provider: "slack", type: "message.send", rule: "ask" })).toEqual({ effect: "hold", reason: "slack message.send requires owner approval" });
        expect(guard(outboundSend, { provider: "slack", type: "message.edit", rule: "never" })).toEqual({
            effect: "deny",
            reason: "slack message.edit is refused by the owner's guardrails",
        });
    });
});

// A gateway rule that says ask follows the owner's guardrail for `connectors.requests`; one that says allow or deny is
// the card's own and the guardrails do not move it.
describe("credential.request", () => {
    test("an ask rule goes under allow, asks under ask, and the card's allow and deny stand whatever the guardrail", () => {
        expect(guard(credentialRequest, { rule: "ask", guardrail: "allow", passed: false, canPark: false }).effect).toBe("allow");
        expect(guard(credentialRequest, { rule: "ask", guardrail: "ask", passed: false, canPark: true }).effect).toBe("hold");
        expect(guard(credentialRequest, { rule: "ask", guardrail: "ask", passed: true, canPark: true }).effect).toBe("allow");
        expect(guard(credentialRequest, { rule: "ask", guardrail: "ask", passed: false, canPark: false }).effect).toBe("deny");
        expect(guard(credentialRequest, { rule: "deny", guardrail: "allow", passed: true, canPark: true }).effect).toBe("deny");
        expect(guard(credentialRequest, { rule: "allow", guardrail: "ask", passed: false, canPark: false }).effect).toBe("allow");
    });
});

describe("command.run", () => {
    // Baseline live command context, sandbox locus, used by the hard-rule tests below.
    const ran = { locus: "sandbox", live: true } as const;

    test("the hard rule holds the classes where nothing recovers", () => {
        const verdict = guard(commandRun, { commandClass: "system.destructive", ...ran });
        expect(verdict.effect).toBe("hold");
        expect(verdict.reason).toContain("nothing here undoes");
    });

    // Narrow on purpose: widening the hard rule to any of these would recreate the old floor under a new name.
    test("everything else is left to the policy in the sandbox", () => {
        for (const commandClass of [
            "git.destructive",
            "files.destructive",
            "container.state",
            "secrets.access",
            "package.publish",
            "network.outbound",
        ] as const) {
            expect(guard(commandRun, { commandClass, ...ran }).effect, commandClass).toBe("allow");
        }
    });

    // A device isn't rebuilt from an image like this container, so the judge holds what the sandbox would allow.
    test("a device holds every class that destroys something", () => {
        for (const commandClass of ["files.destructive", "system.destructive", "container.state"] as const) {
            expect(guard(commandRun, { commandClass, locus: "device", live: true }).effect, commandClass).toBe("hold");
        }
    });

    test("a class the command only mentions is not held, at either locus", () => {
        for (const locus of ["sandbox", "device"] as const) {
            const verdict = guard(commandRun, { commandClass: "system.destructive", locus, live: false });
            expect(verdict.effect, locus).toBe("allow");
            expect(verdict.reason, locus).toContain("only mentions");
        }
    });

    test("the reason says what the command would do, not which class matched", () => {
        expect(guard(commandRun, { commandClass: "system.destructive", ...ran }).reason).toContain(COMMAND_CLASS_LABELS["system.destructive"]);
    });

    test("the hold carries no auto-run window", () => {
        expect(guard(commandRun, { commandClass: "system.destructive", ...ran })).not.toHaveProperty("autoRunAfterS");
    });
});

describe("wakeSourceOf", () => {
    test("maps each trigger to its admission key, splitting a stranger-reachable source off the listener family", () => {
        expect(wakeSourceOf({ kind: "schedule", cron: "0 9 * * *" })).toBe("schedule");
        expect(wakeSourceOf({ kind: "event" })).toBe("event");
        expect(wakeSourceOf({ kind: "listener", provider: "discord" })).toBe("listener");
        expect(wakeSourceOf({ kind: "listener", provider: "webchat" }, "visitor")).toBe("webchat");
        expect(wakeSourceOf({ kind: "workspace", event: "agent.landed" })).toBe("workspace");
    });

    test("reads a stranger's floor off the source's declaration, never off its provider's name", () => {
        // A provider named like a core one floors as a team chat unless its source says strangers reach it.
        expect(wakeSourceOf({ kind: "listener", provider: "webchat" })).toBe("listener");
        expect(wakeSourceOf({ kind: "listener", provider: "issues" })).toBe("listener");
        expect(wakeSourceOf({ kind: "listener", provider: "acme-chat" }, "visitor")).toBe("webchat");
        expect(wakeSourceOf({ kind: "listener", provider: "acme-crashes" }, "report")).toBe("issues");
        // A declaration means nothing on a trigger that is not a listener.
        expect(wakeSourceOf({ kind: "event" }, "report")).toBe("event");
    });

    test("holds a contact source to the contact floor only where a stranger's contact request can reach the trigger", () => {
        expect(wakeSourceOf({ kind: "listener", provider: "s2s" }, "contact")).toBe("contact");
        expect(wakeSourceOf({ kind: "listener", provider: "s2s", eventType: "contact.request" }, "contact")).toBe("contact");
        // Only a contact a person accepted sends these, so they answer to the team chat's floor.
        expect(wakeSourceOf({ kind: "listener", provider: "s2s", eventType: "message" }, "contact")).toBe("listener");
        expect(wakeSourceOf({ kind: "listener", provider: "s2s", eventType: "report" }, "contact")).toBe("listener");
        expect(wakeSourceOf({ kind: "listener", provider: "s2s", eventType: "task.request" }, "contact")).toBe("listener");
        // A visitor or a reporter may send anything its source carries, so an event filter keeps their floor.
        expect(wakeSourceOf({ kind: "listener", provider: "acme-chat", eventType: "message" }, "visitor")).toBe("webchat");
        expect(wakeSourceOf({ kind: "listener", provider: "acme-crashes", eventType: "report" }, "report")).toBe("issues");
    });
});

// Only outside content holds a move; once it has, the owner's guardrail for `agents.spawnAfterOutside` on the provider
// decides (resolved by the caller, item before use case). settings.json's `agents.spawn` keys are no longer read.
describe("agents.spawn", () => {
    test("an untainted parent's move goes whatever the guardrail says", () => {
        expect(guard(childSpawn, { provider: "cursor", rule: "never" }).effect).toBe("allow");
        expect(guard(childSpawn, { provider: "cursor", rule: "ask" }).effect).toBe("allow");
    });

    test("after outside content, the guardrail decides: allow goes, ask holds on a card, never refuses", () => {
        const held = guard(childSpawn, { provider: "claude", rule: "ask", outsideSource: "webchat" });
        expect(held.effect).toBe("hold");
        expect(held.reason).toContain("webchat");
        // The owner's way to decide it for good is named on the card (2026-11-24: a subagent's spawn waited out a night).
        expect(held.reason).toContain("(the owner's guardrails decide this, per provider: `agents.spawnAfterOutside`)");
        expect(guard(childSpawn, { provider: "claude", rule: "allow", outsideSource: "webchat" }).effect).toBe("allow");
        expect(guard(childSpawn, { provider: "claude", rule: "never", outsideSource: "webchat" })).toEqual({
            effect: "deny",
            reason: "this turn has taken in content from outside (webchat), and the owner's guardrails refuse subagents on claude after that",
        });
    });

    // The reason is the card's whole explanation to the owner, so a terse source must never read as a different one: a
    // message from a conversation once read as "a subagent on <its id>, a runtime with no permission rules".
    test("names where the outside content came from in plain words", () => {
        const reasonFor = (outsideSource: string): string | undefined => guard(childSpawn, { provider: "claude", rule: "ask", outsideSource }).reason;
        expect(reasonFor("runtime:pi")).toContain("(the report of a subagent on pi, a runtime with no permission rules of its own)");
        expect(reasonFor("agent:clear-marsh-8c46")).toContain("(a message from another conversation, `clear-marsh-8c46`)");
        expect(reasonFor("agent:clear-marsh-8c46")).not.toContain("runtime");
        expect(reasonFor("a fetched page")).toContain("(a fetched page)");
    });
});

// The host guard's whole table. No judge in the input, so none can move a row: a judge that allowed, was off, or could
// not be reached is the same row as no judge at all, for a guard that is on and one that is off.
describe("secret.send", () => {
    // A live conversation to raise the card in, whoever started its turn: an unattended one's card waits like any other.
    const askable = { canPark: true, rule: "ask" as const };

    test("a secret whose guard is off, or a use whose every host is on the list, goes", () => {
        expect(guard(secretSend, { guarded: false, destination: "outside", ...askable })).toEqual({
            effect: "allow",
            reason: "no secret this spends has its host guard on",
        });
        expect(guard(secretSend, { guarded: true, destination: "inside", ...askable, rule: "never" })).toEqual({
            effect: "allow",
            reason: "every host this names is on the secret's list",
        });
    });

    test("off the list, or unreadable, holds for a person where the guardrail asks or queues", () => {
        expect(guard(secretSend, { guarded: true, destination: "outside", ...askable })).toEqual({
            effect: "hold",
            reason: "this sends a host-guarded secret to a host off its list, so a person has to approve it",
        });
        expect(guard(secretSend, { guarded: true, destination: "unreadable", ...askable })).toEqual({
            effect: "hold",
            reason: "where this sends a host-guarded secret cannot be read from it, so a person has to approve it",
        });
        expect(guard(secretSend, { guarded: true, destination: "outside", ...askable, rule: "queue" })).toEqual({
            effect: "hold",
            reason: "this sends a host-guarded secret to a host off its list, so it is queued for a person",
        });
    });

    test("the guardrail's allow lets it go as if the guard were off, and its never refuses, live conversation or not", () => {
        expect(guard(secretSend, { guarded: true, destination: "outside", canPark: false, rule: "allow" })).toEqual({
            effect: "allow",
            reason: "this sends a host-guarded secret to a host off its list, and the owner's guardrails let it go",
        });
        expect(guard(secretSend, { guarded: true, destination: "unreadable", ...askable, rule: "never" })).toEqual({
            effect: "deny",
            reason: "where this sends a host-guarded secret cannot be read from it, and the owner's guardrails refuse that",
        });
    });

    test("with no conversation to ask in it refuses, never lets it through", () => {
        expect(guard(secretSend, { guarded: true, destination: "outside", canPark: false, rule: "ask" })).toEqual({
            effect: "deny",
            reason: "this sends a host-guarded secret to a host off its list, and there is no live conversation to ask in",
        });
        expect(guard(secretSend, { guarded: true, destination: "unreadable", canPark: false, rule: "queue" })).toEqual({
            effect: "deny",
            reason: "where this sends a host-guarded secret cannot be read from it, and there is no live conversation to ask in",
        });
    });
});
