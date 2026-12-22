import { hostAllowed, type HostGuardSetting } from "@intentic/sandbox-contract/policy/secret-hosts";
import { ruleRank } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import type { SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { type AskDeps, askPerson, type OwnersRule, type Question, type Verdict, verdictOf } from "../../guard/ask-person.js";
import { type Asked, callWords } from "../../guard/ask-words.js";
import { conversationTaintSource } from "../../guard/turn-taint.js";
import type { GuardrailsService } from "../../guardrails/guardrails-service.js";
import { opt } from "../../opt.js";
import { type HostReading, type GuardedName, guardForName, readHosts } from "../guards/host-guards.js";
import type { SecretTarget } from "../secret-access.js";
import { askToLoosen, type WidenVerdict } from "./loosen-guard.js";
import { both, destinationOf, either, type HeldReading, programAskOf, sendCall, sentenceOf, titleOf, whereOf } from "./send-words.js";

// The check every exit makes before a secret's value leaves: where the reference becomes a value, after the command gate
// has had its say and whatever it said. For a secret whose host guard is on, a use whose every named host is on the list
// goes; one aimed off the list, or anywhere its text cannot show, is answered as the owner's guardrails say for that
// secret (`secrets.newHost`, item its subject: docs/architecture/guardrails.md): allow lets it go as if the guard were off,
// ask raises a card in the live conversation and waits for a person, queue answers at once and waits for the owner as a
// need (guard/ask-person.ts), never refuses. In a turn that took in outside content it answers no looser than
// `outside.risky`, which Comfort queues. A keyring's own list (a secret kept on one of the owner's computers) is that
// computer's, and asks whatever the guardrails say. With nobody to ask, a use that would ask or queue is refused. A
// secret whose guard is off is never asked about here. No judge is consulted, so none can let a guarded use through, and
// none being unreachable does either. The one standing yes is a person's own: a card's "Allow <secret> anywhere in this
// conversation" lets that conversation send it past its guard from then on, until it is taken back on the Grants page.

export interface HostGuardGateDeps extends AskDeps {
    // Every guard as each secret's own setting has it (a keyring's first), never read through the guardrails: the gate
    // weighs them itself, per use. A rejection (the owner's file exists but cannot be read) refuses rather than lets
    // anything by.
    readonly guards: () => Promise<readonly SecretHostGuard[]>;
    // The owner's guardrails, for `secrets.newHost`. Absent, every use off a list asks, as before the guardrails.
    readonly guardrails?: Pick<GuardrailsService, "rule">;
    // Secrets a conversation may send past their guard, answered on this gate's own card; absent keeps every use asking.
    readonly grants?: SecretPasses;
}

// "Allow <secret> anywhere in this conversation", kept per conversation by registry name.
export interface SecretPasses {
    readonly of: (conversationId: string) => Promise<readonly string[]>;
}

export interface HostGuardCheck {
    // Registry names this use spends (`GITHUB_TOKEN`, `github/token`).
    readonly names: readonly string[];
    readonly target: SecretTarget;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

// The agent asking the owner to loosen a secret's guard, by a host (`secrets hosts … add`) or off (`secrets hosts … off`):
// the one change to a guard it cannot make alone.
export interface WidenRequest {
    readonly subject: string;
    // The guard in force now, and the one asked for.
    readonly from: HostGuardSetting;
    readonly to: HostGuardSetting;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export interface HostGuardGate {
    readonly check: (input: HostGuardCheck) => Promise<Verdict>;
    readonly widen: (input: WidenRequest) => Promise<WidenVerdict>;
}

// What the agent reads where there is nobody to ask.
const TO_SEND_FREELY =
    "To use it without a card, keep every host the command names on its list (`secrets hosts` shows it) and let the reader follow where it goes: a curl, wget or git command — piped into a reader like `jq` or `head`, or joined to more by `&&` or `;` — is read, but a script, an interpreter (`python -c`, `node -e`), a subshell, `curl -L`, or a host from a variable filled in as it runs is not (one set to a plain value earlier in the line, `R=https://…; curl $R/x`, is read).";

// The card's question: turning the guard off, or adding hosts to it.
const wideningTitle = (request: WidenRequest): string => {
    if (!request.to.guard) {
        return `Turn off ${request.subject}'s host guard, so the agent may send it anywhere?`;
    }
    const added = request.to.hosts.filter((host) => !request.from.hosts.includes(host));
    return `Let the agent also send ${request.subject} to ${both(added)} without asking?`;
};

// The guard as it stands, for the card's explanation.
const standing = (request: WidenRequest): string =>
    request.from.hosts.length === 0
        ? `${request.subject}'s host guard asks before every use now.`
        : `${request.subject}'s host guard lets it go unasked only to ${either(request.from.hosts)} now. Anything else asks first, every time.`;

// Whether a person already let this conversation send every one of these past its guard. An unreadable grant file reads
// as no, which asks rather than sends.
const passed = async (deps: HostGuardGateDeps, conversationId: string, names: readonly string[]): Promise<boolean> => {
    if (deps.grants === undefined) {
        return false;
    }
    // allow(silent-catch): an unreadable grant file reads as no grant, which asks a person rather than sends.
    const granted = await deps.grants.of(conversationId).catch((): readonly string[] => []);
    return names.every((name) => granted.includes(name));
};

// The question a person answers about one use, on a card or on the need it is queued on.
const questionOf = (deps: HostGuardGateDeps, input: HostGuardCheck, held: NewHost & { readonly reading: HeldReading }): Question => {
    const { reading } = held;
    const names = reading.guarded.map((entry) => entry.name);
    const sentence = sentenceOf(reading, input.target);
    const title = titleOf(reading, input.target);
    // Only where the use names its hosts: a script or a window has none to add.
    const hosts = reading.destination === "outside" ? reading.hosts : undefined;
    return {
        explain: sentence,
        card: {
            kind: "permission",
            toolName: input.target.tool,
            title,
            displayName: "Send secret",
            ...opt("program", programAskOf(input.target, reading.guarded)),
            explain: sentence,
            ...opt("alwaysLabel", deps.grants === undefined ? undefined : `Allow ${both(names)} anywhere in this conversation`),
            ...opt("keepLabel", hosts === undefined ? undefined : `Always allow ${both(names)} to ${both(hosts)}`),
        },
        need: () => ({ title, call: sendCall(input.target, reading), useCase: "secrets.newHost", ...opt("item", held.item) }),
        keeps: { keeps: "secret-send", secrets: names, ...opt("hosts", hosts === undefined ? undefined : [...hosts]) },
    };
};

// The exact use within its conversation: the same names to the same place by the same text.
const sendKey = (input: HostGuardCheck): string => [input.target.tool, ...input.names, whereOf(input.target)].join("\u0000");

// What the owner's guardrails answer for one secret a use sends off its list. A keyring's own list asks whatever they say.
type NewHost = GuardrailDecision & { readonly item?: string };
const KEYRING_ASKS: NewHost = { rule: "ask", source: "posture" };

// Whether this secret is one the use sends off its list: every one of them where the destination cannot be read, else one
// whose list leaves out a host the use names.
const offList = (reading: HeldReading, entry: GuardedName): boolean =>
    reading.destination === "unreadable" || reading.hosts.some((host) => !hostAllowed(entry.hosts, host));

// The secrets a use sends off their lists that the guardrails do not let go, with the strictest answer among them and the
// reading narrowed to them, so the card and the refusal name only what holds the use; allowed where none does.
const heldBy = (
    deps: HostGuardGateDeps,
    guards: readonly SecretHostGuard[],
    reading: HeldReading,
    tainted: boolean,
): NewHost & { readonly reading: HeldReading } => {
    const answers = reading.guarded
        .filter((entry) => offList(reading, entry))
        .map((entry) => {
            const guarded = guardForName(guards, entry.name);
            if (guarded?.source === "keyring") {
                return { entry, answer: KEYRING_ASKS };
            }
            const item = guarded?.subject ?? entry.name;
            const decision = deps.guardrails?.rule("secrets.newHost", { item, tainted, risky: true }) ?? { rule: "ask", source: "posture" };
            return { entry, answer: { ...decision, item } satisfies NewHost };
        });
    const held = answers.filter(({ answer }) => answer.rule !== "allow");
    const strictest = held.reduce<NewHost | undefined>(
        (most, { answer }) => (most === undefined || ruleRank(answer.rule) > ruleRank(most.rule) ? answer : most),
        undefined,
    );
    if (strictest === undefined) {
        return { rule: "allow", source: "posture", reading };
    }
    // Only the secrets the guardrails let go drop out: one on its list stays named, as it always was.
    const allowed = new Set(answers.filter(({ answer }) => answer.rule === "allow").map(({ entry }) => entry));
    if (allowed.size === 0) {
        return { ...strictest, reading };
    }
    const guarded = reading.guarded.filter((entry) => !allowed.has(entry));
    const narrowed: HeldReading =
        reading.destination === "outside"
            ? { ...reading, guarded, hosts: reading.hosts.filter((host) => guarded.some((entry) => !hostAllowed(entry.hosts, host))) }
            : { ...reading, guarded };
    return { ...strictest, reading: narrowed };
};

// The guards and what this use's destination means against them, or the refusal an unreadable guard file gives.
const readUse = async (
    deps: HostGuardGateDeps,
    input: HostGuardCheck,
): Promise<{ readonly guards: readonly SecretHostGuard[]; readonly read: HostReading } | Verdict> => {
    try {
        const guards = await deps.guards();
        return { guards, read: readHosts(guards, input.names, destinationOf(input.target)) };
    } catch {
        return {
            allow: false,
            reason:
                "The secret could not be used: the owner's secret host guards could not be read, so it was refused rather than sent on a guess.",
        };
    }
};

// Nothing here is asked where a person already let this conversation send these past their guard; never still refuses.
const ruleFor = async (deps: HostGuardGateDeps, held: NewHost & { readonly reading: HeldReading }, askedIn: string | undefined): Promise<OwnersRule> => {
    const names = held.reading.guarded.map((entry) => entry.name);
    return held.rule !== "never" && askedIn !== undefined && (await passed(deps, askedIn, names)) ? { rule: "allow", source: "item" } : held;
};

export const createHostGuardGate = (deps: HostGuardGateDeps): HostGuardGate => ({
    widen: (request) =>
        askToLoosen(deps, {
            gate: "host-guard",
            toolName: "secrets.hosts",
            entry: "host",
            subject: request.subject,
            to: request.to,
            title: wideningTitle(request),
            standing: standing(request),
            conversationId: request.conversationId,
            signal: request.signal,
        }),
    check: async (input) => {
        const use = await readUse(deps, input);
        if ("allow" in use) {
            return use;
        }
        const { guards, read } = use;
        if (read.destination === "none" || read.destination === "inside") {
            return { allow: true };
        }
        const tainted = input.conversationId !== undefined && conversationTaintSource(input.conversationId) !== undefined;
        const held = heldBy(deps, guards, read, tainted);
        const asked: Asked = await askPerson(deps, {
            gate: "secret-send",
            conversationId: input.conversationId,
            key: sendKey(input),
            words: { ...callWords(sendCall(input.target, held.reading)), lead: sentenceOf(held.reading, input.target) },
            standing: "any",
            wait: { signal: input.signal },
            rule: (askedIn) => ruleFor(deps, held, askedIn),
            judge: () => questionOf(deps, input, held),
        });
        return !asked.yes && asked.why === "nowhere" ? { allow: false, reason: `${asked.text} ${TO_SEND_FREELY}` } : verdictOf(asked);
    },
});
