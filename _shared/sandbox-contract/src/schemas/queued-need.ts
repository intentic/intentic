import { z } from "zod";
import {
    CardOfferRequestSchema,
    CredentialOfferRequestSchema,
    PaymentOfferRequestSchema,
    PermissionRequestSchema,
    QuestionRequestSchema,
} from "../events/requests.js";
import { CardRailSchema } from "../protocol/cards/card-purchase.js";
import { GuardrailSourceSchema, GuardrailUseCaseSchema } from "./guardrails.js";

// The `queued` and `asked` needs (schemas/needs.ts): a call a gate asks a
// person about before it runs. The owner's guardrails say only how long the call holds for the answer: `queue` answers at once,
// `ask` waits as long as the call may. The need waits with no clock either way, across the turn's end and a restart, and
// a yes nobody was holding for wakes the conversation to make exactly the same call again, which then runs once. The gate
// raises it itself, never the agent, so every word here is the daemon's: the call is quoted as the agent made it, which is
// the point of showing it. An `asked` one is drawn as the card of its kind, a `queued` one as its call.

// The longest call text a need carries. A longer one is clipped for the card (`clipped`); the opaque key still names the
// whole call, so only the exact call collects the yes.
export const QUEUED_TEXT_MAX = 20_000;

// The longest folder a device call's need carries. A longer one is clipped for the card, which then says so (`clipped`).
export const QUEUED_WHERE_MAX = 1_000;

// The longest environment name (run_command's `in`) a device call's card carries, queued or live.
export const QUEUED_IN_MAX = 200;

export const QUEUED_GATES = ["device-command", "secret-send", "outward", "payment", "card", "manage"] as const;
export const QueuedGateSchema = z
    .enum(QUEUED_GATES)
    .describe(
        "Which gate queued it: device-command (a delete on one of the owner's computers in a turn that took in outside content), secret-send (a secret going off its host list), outward (an outward action: a message as the owner, a post), payment (a payment above the cap, or every payment where the guardrails queue them), card (a card purchase, where the guardrails queue payments), manage (something a person does in the editor, pressed by an agent: a runner added, an extension updated).",
    );
export type QueuedGate = z.infer<typeof QueuedGateSchema>;

// Every gate that asks a person: the ones a guardrail may queue, and the ones that only ever ask.
export const AskGateSchema = z
    .enum([...QUEUED_GATES, "command", "install", "restart", "credential", "host-guard", "program-guard", "gateway", "sandbox-create", "sandbox-remove", "sandbox-move"])
    .describe("Which gate asked.");
export type AskGate = z.infer<typeof AskGateSchema>;

// The card an ask is drawn as: today's frame of its kind, whose `requestId` is the need's own id once it is drawn
// (policy/guardrails/gate-card.ts). Who may answer is read off it (guard/answerers.ts), live and after a restart alike.
export const GateCardSchema = z.discriminatedUnion("kind", [
    PermissionRequestSchema,
    QuestionRequestSchema,
    PaymentOfferRequestSchema,
    CardOfferRequestSchema,
    CredentialOfferRequestSchema,
]);
export type GateCard = z.infer<typeof GateCardSchema>;

// What the gate says of the call, for every way it can come out (guard/ask-words.ts builds each sentence from these), kept
// with the need so an answer after a restart reads as one before it.
export const AskWordsSchema = z.object({
    who: z.string().optional().describe('Who is asked, as a sentence names them; absent is "the owner".'),
    lead: z.string().optional().describe("What the gate says of the call ahead of any refusal, where the reason it was held helps the agent word another one."),
    doing: z.string().describe('What was asked, as "allowed <doing>" reads it: `running this on "omen"`.'),
    call: z.string().optional().describe("The exact call, quoted when a wake repeats it, where there is text worth quoting."),
    notYet: z.string().describe('That nothing happened yet: "It has not run yet".'),
    again: z.string().describe("How to make the same call again."),
    declinedSo: z.string().describe('What anything but a yes leaves undone, as "so <declinedSo>" reads it: "it did not run".'),
    another: z.string().optional().describe('What a different try would look like, as "do not <another>" reads it.'),
});
export type AskWords = z.infer<typeof AskWordsSchema>;

/** Where a conversation's standing yes reaches an ask: any does, only the auto-approve mark (a call that asks every time), or none (only a person's own answer to this one). */
export const StandingReachSchema = z.enum(["any", "mark", "none"]);
export type StandingReach = z.infer<typeof StandingReachSchema>;

// What a lasting yes leaves behind, by the gate that offers one: a line of the owner's command policy; the conversation's
// own installs; a secret let past its host guard in this conversation, or kept on the hosts its guard lists; a pass past one
// of the credential gateway's rules.
export const AskKeepsSchema = z.discriminatedUnion("keeps", [
    z.object({ keeps: z.literal("policy-line"), line: z.string() }),
    z.object({ keeps: z.literal("installs") }),
    z.object({ keeps: z.literal("secret-send"), secrets: z.array(z.string()), hosts: z.array(z.string()).optional() }),
    z.object({ keeps: z.literal("gateway-rule"), capability: z.string(), rule: z.string(), said: z.string() }),
]);
export type AskKeeps = z.infer<typeof AskKeepsSchema>;

// How far a yes goes past the one call: `always` and `keep` are what the card's own labels name, `everything` the
// conversation-wide yes.
export const YesReachSchema = z
    .enum(["always", "keep", "everything"])
    .describe("How far the yes goes past this one call: always and keep are what the card's two lasting answers name, everything allows whatever else this conversation asks. Absent is once.");
export type YesReach = z.infer<typeof YesReachSchema>;

const callText = z.string().max(QUEUED_TEXT_MAX);

const DeviceCallSchema = z.object({
    gate: z.literal("device-command"),
    device: z.string().min(1).max(200).describe("The computer it would happen on, by the name the call gave it."),
    program: callText.describe("Exactly what would run there: the command, the application or document started, or the text typed."),
    how: z
        .enum(["command", "phone-command", "app-launch", "typed"])
        .describe(
            "How the call carries it: a command for the computer's shell, one for the shell of the phone attached to it, an application, URL or document started, or text typed where a terminal could run it.",
        ),
    admin: z.boolean().optional().describe("It would run as administrator."),
    cwd: z
        .string()
        .max(QUEUED_WHERE_MAX)
        .optional()
        .describe("The folder it would run in, as the call named it. Absent where the call named none, so it runs in the tool's default folder."),
    in: z
        .string()
        .max(QUEUED_IN_MAX)
        .optional()
        .describe('The environment on that computer it would run in, as the call named it: `wsl` or `wsl:<distro>` on a Windows PC, `windows` from inside a WSL distro. Absent for the computer itself.'),
});

const SecretSendCallSchema = z.object({
    gate: z.literal("secret-send"),
    secrets: z.array(z.string().min(1).max(200)).min(1).max(20).describe("The secrets it would send, by the names they are stored under."),
    tool: z.string().max(200).describe("The tool the use goes through, as the agent's runtime names it."),
    text: callText
        .optional()
        .describe("Exactly what would carry them: the command or script, the page, or the server a call goes to. Absent for a value typed into a window or an app, which has no text worth quoting."),
    hosts: z.array(z.string().max(253)).max(50).describe("The hosts it would go to that its host guard does not list; empty where its destination cannot be read."),
    place: z.string().max(400).describe("Where it would go, in words: the hosts, a window on a computer, or somewhere its text does not show."),
});

const OutwardCallSchema = z.object({
    gate: z.literal("outward"),
    provider: z.string().min(1).max(200).describe("The provider the action is for, as the extension declaring it names it."),
    type: z.string().min(1).max(200).describe("The action, as declared: `message.send`, `post.create`."),
    text: callText.describe("Exactly what would carry it out: the command, or the request line."),
});

const PaymentCallSchema = z.object({
    gate: z.literal("payment"),
    amountUsd: z.string().max(40).describe("What it would pay, in US dollars, as the endpoint's challenge priced it."),
    payTo: z.string().max(200).describe("Who would be paid: the address the challenge names."),
    host: z.string().max(253).describe("The host the request goes to."),
    network: z.string().max(80).describe("The network it would be paid on."),
    method: z.string().max(16).describe("The request's method."),
    url: z.string().max(4000).describe("The request's URL."),
});

// (2026-12-21) A card purchase (protocol/cards/card-purchase.ts): what its card would be bound to, as its offer card shows it.
const CardCallSchema = z.object({
    gate: z.literal("card"),
    rail: CardRailSchema,
    merchantUrl: z.string().max(4000).describe("The merchant's page the agent named."),
    merchantHost: z.string().max(253).describe("The host the card would be bound to."),
    amount: z.string().max(40).describe("The amount, in the currency's own decimals."),
    amountMinor: z.number().int().positive().describe("The same amount in minor units, what the owner's approval binds to."),
    currency: z.string().max(8).describe("ISO 4217, lowercase."),
    limit: z.string().max(40).describe("The most the card may take, with the platform's buffer."),
});

// (2026-12-28) Something a person does in the editor, pressed by an agent through its `manage` command.
const ManageCallSchema = z.object({
    gate: z.literal("manage"),
    action: z.string().min(1).max(200).describe("The action, by the name `manage` lists it under: `peers.addRunner`."),
    text: callText.describe("Exactly what was pressed: the `manage` command with everything it was given."),
});

export const QueuedCallSchema = z
    .discriminatedUnion("gate", [DeviceCallSchema, SecretSendCallSchema, OutwardCallSchema, PaymentCallSchema, CardCallSchema, ManageCallSchema])
    .describe("Which gate queued it and exactly what it would do, as the card shows it.");
export type QueuedCall = z.infer<typeof QueuedCallSchema>;

// What both kinds of ask carry: which call it is, and what its answer left on it.
const askedAbout = {
    source: z
        .union([GuardrailSourceSchema, z.literal("allow-list")])
        .describe("Where the guardrails' answer came from, as the guardrails say it, or allow-list: a payment the guardrails would allow, to a host off the wallet's allow list."),
    explain: z
        .string()
        .max(2000)
        .optional()
        .describe("What the gate said of the call, where it said something: the safety judge's sentence on a device command, a secret's host guard lists against where the use sends it."),
    key: z.string().min(1).max(128).describe("Opaque, never shown: names the exact call within its conversation, so the same call again finds this need."),
    loggedAt: z.number().optional().describe("When the safety log recorded the call: the entry the owner's answer is written beside."),
    usedAt: z
        .number()
        .optional()
        .describe("When the owner's yes was spent: the same call ran then. A yes is used once; the same call after that is decided afresh."),
    // (2026-12-21) A payment's yes as the editor gives it: the owner's approval of exactly this payment on the platform,
    // which the wallet's signer asks for above its "pay without asking" ceiling. Absent from an older editor's yes.
    approvalId: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("The owner's approval of this payment on the platform (api `wallet.approve`), which their yes carried; the payment it releases spends it."),
};

// (2026-12-27) Where the outside content a turn took in came from, hop by hop, nearest first: the conversations whose
// messages carried it, then where it first came in. The same chain `because` says in words (guard/turn-taint.ts
// `taintWords`), so the card can draw it rather than quote a sentence that grows a clause per hop.
export const OUTSIDE_HOPS_MAX = 8;
export const OutsideHopSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("conversation"),
        handle: z.string().min(1).max(200).describe("Another conversation whose message carried it, by its handle."),
    }),
    z.object({
        kind: z.literal("runtime"),
        runtime: z.string().min(1).max(200).describe("A subagent's report from a runtime with no permission rules of its own."),
    }),
    z.object({
        kind: z.literal("source"),
        words: z.string().min(1).max(400).describe("Where it first came in, in the words a person reads: `a fetched web page`, a tool's name."),
    }),
]);
export type OutsideHop = z.infer<typeof OutsideHopSchema>;

export const QueuedNeedSchema = z.object({
    kind: z.literal("queued"),
    call: QueuedCallSchema,
    clipped: z.boolean().optional().describe("The call's text, or a device call's folder, was longer than a need carries, so the card shows its head."),
    useCase: GuardrailUseCaseSchema.describe("The guardrail use case whose answer queued it."),
    item: z
        .string()
        .max(400)
        .optional()
        .describe("The item that answer was read for: a computer's capability id, a secret's name, `<provider>.<type>`. Absent where the use case is read as a whole."),
    because: z
        .string()
        .max(600)
        .describe("Why it was queued rather than run, in the daemon's words: `this turn took in outside content (a fetched web page)`, `$12.50 is above the owner's cap for payments made unasked`."),
    outsideFrom: z
        .array(OutsideHopSchema)
        .min(1)
        .max(OUTSIDE_HOPS_MAX)
        .optional()
        .describe(
            "Where the outside content that held it came from, nearest first, where `source` is outside and the turn's source could be read. Absent on one queued before 2026-12-27.",
        ),
    gate: AskGateSchema.optional().describe("The gate that asked. Absent on one from a sandbox older than this field, whose `call` names it."),
    words: AskWordsSchema.optional().describe("What the gate says of the call, for the words its answer reaches the agent in. Absent as `gate` is."),
    ...askedAbout,
});
export type QueuedNeed = z.infer<typeof QueuedNeedSchema>;

// The `asked` need: the same ask where the guardrails say `ask`, or where its gate always does.
export const AskedNeedSchema = z.object({
    kind: z.literal("asked"),
    card: GateCardSchema.describe("The card it is drawn as."),
    call: QueuedCallSchema.optional().describe("What the call would do, for a gate that may also queue it."),
    gate: AskGateSchema,
    words: AskWordsSchema,
    standing: StandingReachSchema.describe("Which standing yes of the conversation's answers it."),
    keeps: AskKeepsSchema.optional().describe("What a lasting yes leaves behind, where the card offers one."),
    insist: z.literal(true).optional().describe("Its people's devices are told even while they work elsewhere in the editor."),
    reach: YesReachSchema.optional(),
    ...askedAbout,
});
export type AskedNeed = z.infer<typeof AskedNeedSchema>;

/** A call a gate asked a person about, whichever way the guardrails had it asked. */
export const GateNeedSchema = z.discriminatedUnion("kind", [QueuedNeedSchema, AskedNeedSchema]);
export type GateNeed = z.infer<typeof GateNeedSchema>;

/** Whether a gate raised it, about a call it holds, rather than an agent about what it lacks. */
export const isGateNeed = <N extends { readonly subject: { readonly kind: string } }>(need: N): need is N & { readonly subject: GateNeed } =>
    need.subject.kind === "queued" || need.subject.kind === "asked";
