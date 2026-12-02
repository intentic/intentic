import { type AdmissionPolicy, type AdmissionRule, type CommandClass, type CommandLocus, isOwnWakeSource, type WakeSource } from "@intentic/sandbox-contract/schemas/command-admission";
import { COMMAND_CLASS_LABELS } from "@intentic/sandbox-contract/policy/command-classes";
import { hardRuleClasses } from "@intentic/sandbox-contract/policy/safety-policy";
import type { Trigger } from "@intentic/sandbox-contract/schemas/automations";
import type { ListenerStrangers } from "@intentic/extension-manifest";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { ALLOW, DENY, defineGuardedAction, HOLD } from "./guard.js";
import { taintWords } from "./turn-taint.js";

// Action catalog: every gated decision, defined once and consulted by value. Policy arrives as input rather than being
// fetched here, so decides stay pure and a consult site can't see a different policy than it logs.

// Maps a trigger to its admission-floor key. A listener whose source anyone on the internet reaches gets the floor its
// declaration names (`strangers`, read off the trigger catalogue by the caller: automations/fire/wake-source.ts), since a
// stranger can wake it without the owner wiring anything; every other listener shares `listener`. (2026-11-26) A table
// keyed by provider name (`webchat`, `issues`) decided this before, so an extension's public source could not be held
// to a stranger's floor.
export const wakeSourceOf = (trigger: Trigger, strangers?: ListenerStrangers): WakeSource => {
    switch (trigger.kind) {
        case "schedule":
        // A clock set both of them off, so a one-time wake answers to the rule the owner wrote for schedules rather
        // than to a floor of its own: "hold anything a clock starts" has to mean this too.
        case "once":
            return "schedule";
        case "event":
            return "event";
        case "listener":
            return strangers === undefined || !hearsStrangers(trigger, strangers) ? "listener" : STRANGER_FLOORS[strangers];
        case "workspace":
            return "workspace";
    }
};

// The floor each kind of stranger a source declares answers to, by the wake source it is filed under.
const STRANGER_FLOORS = { visitor: "webchat", report: "issues", contact: "contact" } as const satisfies Readonly<
    Record<ListenerStrangers, WakeSource>
>;

// Whether a stranger can reach this trigger at all. A visitor or a reporter can send whatever the source carries, but a
// sandbox that is not a contact can send only `contact.request` (2026-11-27): a message, a report or a task request
// comes from a contact a person accepted, so a trigger narrowed to one of those answers to the team chat's floor, and
// holding it to the contact floor would hold every accepted contact's message as if a stranger had sent it.
const hearsStrangers = (trigger: Extract<Trigger, { kind: "listener" }>, strangers: ListenerStrangers): boolean =>
    strangers !== "contact" || trigger.eventType === undefined || trigger.eventType === "contact.request";

// The sources a stranger reaches: their floor is the owner's guardrail for `outside.strangers` (docs/architecture/
// guardrails.md), never settings.json, which an agent can write. (2026-12-02) Their `admission` keys (`webchat`, `issues`,
// `contact`) were retired with it.

/**
 * What one source's sessions come to before an automation's own hold: for a stranger's source, the owner's guardrail for
 * `outside.strangers` (allow, ask is a hold, never is a refusal); for the owner's own sources (schedule, event, listener,
 * workspace, workflow), settings.json's `admission` key, which only ever holds back more than the guardrails' allow. Pure.
 */
export const admissionFloorOf = (source: WakeSource, admission: AdmissionPolicy, strangers: GuardrailRule): AdmissionRule => {
    if (isOwnWakeSource(source)) {
        return admission[source];
    }
    return strangers === "allow" ? "allow" : strangers === "never" ? "deny" : "hold";
};

export interface SessionStartInput {
    readonly source: WakeSource;
    // What this source's sessions come to (admissionFloorOf): the owner's guardrail for a stranger's source, the
    // admission key for one of the owner's own.
    readonly floor: AdmissionRule;
    // Per-automation override; absent for doors with none (the workflow release gate).
    readonly requireApproval?: boolean;
    readonly holdForSeconds?: number;
}

// Most-restrictive-wins: deny beats hold beats the holdForSeconds countdown beats allow. Only a bare `holdForSeconds`
// hold carries an autoRun countdown; a floor or requireApproval hold is a plain ask.
export const sessionStart = defineGuardedAction<SessionStartInput>({
    action: "session.start",
    decide: ({ source, floor, requireApproval, holdForSeconds }) => {
        const by = isOwnWakeSource(source) ? "the admission policy" : "the owner's guardrails";
        if (floor === "deny") {
            return DENY(`${source} sessions are refused by ${by}`);
        }
        if (requireApproval === true) {
            return HOLD("this automation asks for approval on every wake");
        }
        if (floor === "hold") {
            return HOLD(`${source} sessions are held for approval by ${by}`);
        }
        if (holdForSeconds !== undefined) {
            return HOLD(`held for ${holdForSeconds}s unless approved or rejected first`, holdForSeconds);
        }
        return ALLOW(`${source} sessions are allowed by ${by}`);
    },
});

export interface OutboundSendInput {
    // The classified action (activity/outbound.ts): the card id its extension declared it under, and the action
    // (`message.send`).
    readonly provider: string;
    readonly type: string;
    // The owner's guardrail for `outward.actions` on it, resolved by the caller (guard/outward-gate.ts outwardRule): the
    // item `<provider>.<type>`, then `<provider>.*`, then the use case and the posture, a stricter settings.json
    // `actionRules` key, and `outside.risky` in a turn that took in outside content.
    readonly rule: GuardrailRule;
}

// Consulted before a declared outward action runs: an extension's command in a turn, a request through the credential
// gateway, an agent's message to a contact, or an action an extension's backend carries out with a card's credential
// (the outward-action door). A hold is a queue or an ask: in a live turn a queued call answers at once and waits for the
// owner as a need (guard/queue/queued-asks.ts), and an asked one raises its card and waits; where neither can go up it
// becomes a refusal pointing at the approvals queue, or, at the backend's door, an approvals-queue item the extension
// carries out once a person says yes.
export const outboundSend = defineGuardedAction<OutboundSendInput>({
    action: "outbound.send",
    decide: ({ provider, type, rule }) => {
        if (rule === "never") {
            return DENY(`${provider} ${type} is refused by the owner's guardrails`);
        }
        if (rule === "queue") {
            return HOLD(`${provider} ${type} is queued for the owner's approval`);
        }
        if (rule === "ask") {
            return HOLD(`${provider} ${type} requires owner approval`);
        }
        return ALLOW(`the owner's guardrails allow ${provider} ${type}`);
    },
});

export interface CommandRunInput {
    // One of the classes the command fell in; a command in two classes is two consults, most-restrictive wins.
    readonly commandClass: CommandClass;
    // Which machine would run it, sandbox or device; the hard rule set differs per locus.
    readonly locus: CommandLocus;
    // Whether the flagged fragment would actually run, not just appear as text (heredoc, comment, quoted arg).
    readonly live: boolean;
}

// Hard rule for classes where nothing recovers (contract safety-policy.ts hardRuleClasses); no verdict can waive it.
// Narrowed only by locus (what a container can rebuild) and whether the fragment would actually run.
export const commandRun = defineGuardedAction<CommandRunInput>({
    action: "command.run",
    decide: ({ commandClass, locus, live }) => {
        // A mention is not an act; checked first since it's the cheaper question and the clearer log reason.
        if (!live) {
            return ALLOW(`this only mentions ${commandClass}, it does not do it`);
        }
        return hardRuleClasses(locus).has(commandClass)
            ? HOLD(`this command would ${COMMAND_CLASS_LABELS[commandClass]}, and nothing here undoes that`)
            : ALLOW(`the ${locus} hard rule does not cover ${commandClass}`);
    },
});

export interface CredentialUseInput {
    // Whether the owner gated this credential at all; false for most uses, so ALLOW is the common, cheap path.
    readonly gated: boolean;
    // Whether this conversation already holds a release for it, looked up by the caller and passed in as a fact.
    readonly granted: boolean;
    // Whether a card can be raised at all: there is a live conversation to draw it in.
    readonly canPark: boolean;
}

// Consulted at every exit a credential can leave through. A hold asks a named approver, not whoever is looking, and
// waits for them however long that takes, whoever started the turn; the only DENY is no conversation to ask in, never
// a policy refusal. 2026-09-30: an unattended turn used to be denied here; rejected, a question nobody has answered
// yet waits (docs/architecture/conventions.md, A person's answers).
export const credentialUse = defineGuardedAction<CredentialUseInput>({
    action: "credential.use",
    decide: ({ gated, granted, canPark }) => {
        if (!gated) {
            return ALLOW("no gate covers this credential");
        }
        if (granted) {
            return ALLOW("this conversation already holds a release for it");
        }
        if (!canPark) {
            return DENY("there is no live conversation to raise the release card in");
        }
        return HOLD("a named approver has to release this credential");
    },
});

export interface SecretSendInput {
    // Whether any secret this use spends has its host guard on; false for most, so ALLOW is the common, cheap path. A
    // secret whose guard is off never reaches the rest of this table, whatever a judge said or could not say.
    readonly guarded: boolean;
    // What the use's own text says of where it goes, read by secrets/secret-destinations.ts: every host it names is on
    // every list, one is not, or the text cannot say.
    readonly destination: "inside" | "outside" | "unreadable";
    // The owner's guardrail for `secrets.newHost` over the secrets this use sends off their lists, the strictest of them
    // (secrets/gates/host-guard-gate.ts): allow reads every guard as off, ask is the card, queue a need for the owner with
    // the call answered at once, never a refusal. A keyring's own list asks whatever the guardrails say. Weighed only off the list.
    readonly rule: GuardrailRule;
    // Whether a card can be raised at all: there is a live conversation to draw it in.
    readonly canPark: boolean;
}

// Consulted where a secret's reference becomes its value. No judge in the input on purpose: the guard is the owner's
// per-secret rule, not an opinion, so a judge that allowed the command, was switched off, or could not be reached changes
// nothing here either way. On, nothing here allows because a judge was missing; off, nothing here asks because one was.
// Past the list, the owner's guardrails decide; the only other DENY is no conversation to ask in: an unattended turn's
// card waits for the owner like any other.
export const secretSend = defineGuardedAction<SecretSendInput>({
    action: "secret.send",
    decide: ({ guarded, destination, rule, canPark }) => {
        if (!guarded) {
            return ALLOW("no secret this spends has its host guard on");
        }
        if (destination === "inside") {
            return ALLOW("every host this names is on the secret's list");
        }
        const why =
            destination === "outside"
                ? "this sends a host-guarded secret to a host off its list"
                : "where this sends a host-guarded secret cannot be read from it";
        if (rule === "allow") {
            return ALLOW(`${why}, and the owner's guardrails let it go`);
        }
        if (rule === "never") {
            return DENY(`${why}, and the owner's guardrails refuse that`);
        }
        if (!canPark) {
            return DENY(`${why}, and there is no live conversation to ask in`);
        }
        return HOLD(rule === "queue" ? `${why}, so it is queued for a person` : `${why}, so a person has to approve it`);
    },
});

export interface CredentialRequestInput {
    // What the card's method and path rules say of one request the credential gateway would attach the credential to
    // (broker/broker-rules.ts): the first rule covering it, or allow when none does.
    readonly rule: "allow" | "ask" | "deny";
    // The owner's guardrail for `connectors.requests` on this connection: what a rule that says ask comes to. allow lets
    // it go; ask is the card. A rule that says allow or deny is not the guardrails' to move.
    readonly guardrail: GuardrailRule;
    // Whether a person already allowed requests under that rule for the rest of this conversation.
    readonly passed: boolean;
    // Whether a card can be raised at all: there is a live conversation to draw it in.
    readonly canPark: boolean;
}

// One request through the credential gateway, against the rules of the card whose credential it would carry. The
// gateway is where the credential is attached, so this decision is enforced, not advised: nothing the agent holds can
// make the same request with the credential any other way.
export const credentialRequest = defineGuardedAction<CredentialRequestInput>({
    action: "credential.request",
    decide: ({ rule, guardrail, passed, canPark }) => {
        if (rule === "allow") {
            return ALLOW("the card's rules allow this request");
        }
        if (rule === "deny") {
            return DENY("the card's rules refuse this request");
        }
        if (guardrail === "allow") {
            return ALLOW("the card's rules ask a person first, and the owner's guardrails let such requests go");
        }
        if (passed) {
            return ALLOW("a person already allowed requests under this rule in this conversation");
        }
        if (!canPark) {
            return DENY("the card's rules ask a person first, and there is no live conversation to ask in");
        }
        return HOLD("the card's rules ask a person before this request");
    },
});

export interface ChildSpawnInput {
    // Provider the child would run on: the item the owner's guardrail is set for.
    readonly provider: string;
    // The owner's guardrail for `agents.spawnAfterOutside` on that provider (allow, ask or never), weighed only once the
    // parent's turn has taken in outside content.
    readonly rule: GuardrailRule;
    // What first brought outside content into the parent's turn (guard/turn-taint.ts), or undefined if none.
    readonly outsideSource?: string;
}

// Consulted on every supervisor mutation (spawn, send, answer, fallback, rehome). Only outside content holds one: a hold
// raises a card on the parent's turn since there's no held form of a spawn, and it refuses only when nobody can ask.
// (2026-12-02) settings.json `actionRules["agents.spawn"]` and `agents.spawn.<provider>` are no longer read: the owner's
// guardrails decide, per provider, where the workspace an agent writes cannot.
export const childSpawn = defineGuardedAction<ChildSpawnInput>({
    action: "agents.spawn",
    decide: ({ provider, rule, outsideSource }) => {
        if (outsideSource === undefined) {
            return ALLOW(`nothing from outside reached this turn, so nothing holds subagents on ${provider}`);
        }
        const outside = `this turn has taken in content from outside (${taintWords(outsideSource)})`;
        if (rule === "never") {
            return DENY(`${outside}, and the owner's guardrails refuse subagents on ${provider} after that`);
        }
        if (rule === "allow") {
            return ALLOW(`${outside}, and the owner's guardrails allow subagents on ${provider} after that`);
        }
        return HOLD(
            `${outside}, and a subagent would spend the owner's accounts on its say-so (the owner's guardrails decide this, per provider: \`agents.spawnAfterOutside\`)`,
        );
    },
});
