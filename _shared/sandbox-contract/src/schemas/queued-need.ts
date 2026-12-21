import { z } from "zod";
import { CardRailSchema } from "../protocol/cards/card-purchase.js";
import { GuardrailSourceSchema, GuardrailUseCaseSchema } from "./guardrails.js";

// The `queued` need (schemas/needs.ts, docs/architecture/guardrails.md "How a gate queues"): a call the owner's
// guardrails answered `queue`. It did not run, the call answered at once, and the turn went on and may end; the need
// waits for the owner with no clock, across the turn's end and a restart, and their yes wakes the conversation to make
// exactly the same call again, which then runs once. The gate raises it itself, never the agent, so every word here is
// the daemon's: the call is quoted as the agent made it, which is the point of showing it.

// The longest call text a need carries. A longer one is clipped for the card (`clipped`); the opaque key still names the
// whole call, so only the exact call collects the yes.
export const QUEUED_TEXT_MAX = 20_000;

// The longest folder a device call's need carries. A longer one is clipped for the card, which then says so (`clipped`).
export const QUEUED_WHERE_MAX = 1_000;

// The longest environment name (run_command's `in`) a device call's card carries, queued or live.
export const QUEUED_IN_MAX = 200;

export const QUEUED_GATES = ["device-command", "secret-send", "outward", "payment", "card"] as const;
export const QueuedGateSchema = z
    .enum(QUEUED_GATES)
    .describe(
        "Which gate queued it: device-command (a delete on one of the owner's computers in a turn that took in outside content), secret-send (a secret going off its host list), outward (an outward action: a message as the owner, a post), payment (a payment above the cap, or every payment where the guardrails queue them), card (a card purchase, where the guardrails queue payments).",
    );
export type QueuedGate = z.infer<typeof QueuedGateSchema>;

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

export const QueuedCallSchema = z
    .discriminatedUnion("gate", [DeviceCallSchema, SecretSendCallSchema, OutwardCallSchema, PaymentCallSchema, CardCallSchema])
    .describe("Which gate queued it and exactly what it would do, as the card shows it.");
export type QueuedCall = z.infer<typeof QueuedCallSchema>;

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
    source: z
        .union([GuardrailSourceSchema, z.literal("allow-list")])
        .describe("Where the queue answer came from, as the guardrails say it, or allow-list: a payment the guardrails would allow, to a host off the wallet's allow list."),
    because: z
        .string()
        .max(600)
        .describe("Why it was queued rather than run, in the daemon's words: `this turn took in outside content (a fetched web page)`, `$12.50 is above the owner's cap for payments made unasked`."),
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
});
export type QueuedNeed = z.infer<typeof QueuedNeedSchema>;
