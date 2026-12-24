import { z } from "zod";
import { StackGrantRefSchema, StackGrantSchema } from "./stack-grants.js";

// The yeses still standing after the ask that got them: what each covers, how the Grants page lists it, and how it is
// taken back.

// A credential gateway card's "Allow requests like this with <name> in this conversation": the `ask` rule it answered
// stops asking that conversation, until somebody takes it back. Kept by the rule's own content, so editing the rule
// asks again.
export const BrokerRulePassSchema = z.object({
    capability: z.string().describe("The capability whose rule asked, by id."),
    rule: z.string().describe("The rule's own identity (its content), so an edited rule is a different one and asks again."),
    said: z.string().describe('The request in a person\'s words, as the card put it: "GET api.github.com/repos/x with GitHub".'),
});
export type BrokerRulePass = z.infer<typeof BrokerRulePassSchema>;

// What a person allowed one conversation (roles/conversation-grants.ts), revocable on the Grants page. Each is a
// release inside its access, never a widening of it: until 2026-11-18 it also held capabilities, folders and shelves a
// card lifted past the conversation's role, retired when a role's limits became access.
export const ConversationGrantSchema = z.object({
    // Answered on an install card's "Allow installs for this conversation", read live by the command gate, so it holds
    // from the install that asked onward, this turn included, and across restarts.
    installs: z
        .boolean()
        .default(false)
        .describe("Whether its own dependency installs run without asking, where the owner's setting would otherwise ask first."),
    // Answered on a host guard's card, "Allow <secret> anywhere in this conversation", read live by the host guard.
    secrets: z
        .array(z.string())
        .default([])
        .describe("Secrets whose host guard it may send past without asking, by registry name."),
    // "Don't ask again for <tool>" on a card whose runtime keeps no such yes itself (Codex, Cursor, OpenCode, Pi, Muse),
    // read as its next call to that tool would ask.
    tools: z.array(z.string()).default([]).describe("Tools it may call without asking, by the runtime's name for each."),
    // Answered on any permission card's Allow menu, read live by the card registry: every later request a person could
    // have allowed once settles as allowed. A request that always asks still asks.
    everything: z
        .boolean()
        .default(false)
        .describe("Whether every request an allow-once could settle is allowed without asking, until somebody takes it back."),
    // Put on from the conversation's card, read live by the card registry (schemas/auto-approve.ts): wider than
    // `everything`, it answers the owner's hard rules too, and the conversations this one starts follow it.
    autoApprove: z
        .boolean()
        .default(false)
        .describe("Whether every permission it or a subagent it starts asks for is approved without asking, the owner's hard rules included."),
    // Answered on a credential gateway card, read live by the gateway as each request its rules would ask about arrives.
    rules: z
        .array(BrokerRulePassSchema)
        .default([])
        .describe("Credential gateway rules that no longer ask before its requests, each with the words a person allowed it in."),
    updatedAt: z.number().describe("When it last changed, in milliseconds."),
    by: z.string().optional().describe("Who last allowed something here."),
});
export type ConversationGrant = z.infer<typeof ConversationGrantSchema>;

// Who a yes the owner's guardrails gave without a card is recorded as (`capabilities.extensions` and `capabilities.proposals` allowed), so the list where a yes is taken back says so.
export const GUARDRAILS_APPROVER = "guardrails";

// A yes that names no conversation: it applies to the whole sandbox, so it is listed beside the per-conversation ones and
// taken back from the same place. Each is kept off the workspace, where no agent writes.
export const OWNER_GRANT_KINDS = ["command-policy", "hook-set", "extension"] as const;
export const OwnerGrantKindSchema = z.enum(OWNER_GRANT_KINDS);
export type OwnerGrantKind = z.infer<typeof OwnerGrantKindSchema>;

export const OwnerGrantSchema = z.discriminatedUnion("kind", [
    // A permission card's "Always: <line>" on a command: the line joins the owner's policy for the safety judge, in every
    // conversation, until somebody takes it back.
    z.object({
        kind: z.literal("command-policy"),
        line: z.string().describe("The policy line the judge reads, exactly as it was accepted on the card."),
        at: z.number().describe("When it was allowed, in milliseconds."),
        by: z.string().optional().describe("Who allowed it, off the verified reply."),
    }),
    // A set of Claude Code hooks approved by its digest (guard/hooks/hook-approvals.ts): turns run its hooks until it is taken back.
    z.object({
        kind: z.literal("hook-set"),
        digest: z.string().describe("The set's fingerprint, what taking it back names."),
        hooks: z.array(z.string()).describe("Each hook in the set in the daemon's words: when it runs and what it runs."),
        at: z.number().describe("When it was approved, in milliseconds."),
        by: z.string().optional().describe("Who approved it: `guardrails` when the owner's guardrails did, without a card; absent for the owner's own press."),
    }),
    // A workspace extension approved for the powers it declared then (capabilities/extension-inventory/extension-approvals.ts).
    z.object({
        kind: z.literal("extension"),
        id: z.string().describe("The extension, by its publisher.name id."),
        powers: z.array(z.string()).describe("What it was approved to do, one power per entry."),
        at: z.number().describe("When it was approved, in milliseconds."),
        by: z.string().optional().describe("Who approved it: `guardrails` when the owner's guardrails did, without a card; absent for the owner's own press or a land."),
    }),
]);
export type OwnerGrant = z.infer<typeof OwnerGrantSchema>;

// Every yes still standing, by conversation, and which gated credentials a named person released to it. Reviewed and
// taken back from Needs you.
export const StandingGrantsSchema = z.object({
    conversations: z.array(
        z.object({
            conversationId: z.string(),
            installs: z.boolean().default(false).describe("Whether its own dependency installs run without asking."),
            secrets: z.array(z.string()).default([]).describe("Secrets it may send past their host guard without asking."),
            tools: z.array(z.string()).default([]).describe("Tools it may call without asking, by the runtime's name for each."),
            everything: z.boolean().default(false).describe("Whether every request an allow-once could settle is allowed without asking."),
            autoApprove: z.boolean().default(false).describe("Whether it and its subagents are approved without asking, the owner's hard rules included."),
            rules: z.array(BrokerRulePassSchema).default([]).describe("Credential gateway rules that no longer ask before its requests."),
            by: z.string().optional().describe("Who last allowed one of those."),
            updatedAt: z.number().optional().describe("When one of those last changed, in milliseconds."),
            releases: z
                .array(z.object({ subject: z.string(), approvedBy: z.string(), at: z.number() }))
                .describe("Gated credentials released to it, until somebody takes one back."),
        }),
    ),
    ownerWide: z
        .array(OwnerGrantSchema)
        .default([])
        .describe("Yeses that name no conversation: command policy lines allowed with Always, approved hook sets, approved workspace extensions."),
    unreadable: z
        .array(OwnerGrantKindSchema)
        .default([])
        .describe("Kinds of owner-wide yes whose record this build could not read: none of that kind stands, and none is listed, until the file is fixed."),
    // Beside `ownerWide` rather than a kind of it: an editor from before would refuse the whole list over a kind it does not know.
    stacks: z
        .array(StackGrantSchema)
        .optional()
        .describe("Managed stacks let receive secrets, newest first. Absent from a sandbox older than the list, and while their record cannot be read."),
});
export type StandingGrants = z.infer<typeof StandingGrantsSchema>;

export const ConversationGrantRevokeSchema = z.object({
    conversationId: z.string(),
    kind: z
        .enum(["release", "install", "secret", "tool", "everything", "auto-approve", "rule"])
        .describe(
            "Which kind of yes: a credential's release, letting its installs run unasked, a secret sent past its host guard, a tool it calls without asking, allowing everything, its auto-approve mark, or a credential gateway rule that stopped asking.",
        ),
    what: z.string().describe("The released credential, secret or tool it named, or the rule's identity; empty for installs, everything and auto-approve."),
    capability: z.string().optional().describe("For a rule, the capability whose rule it is; a rule's identity alone does not say."),
});
export type ConversationGrantRevoke = z.infer<typeof ConversationGrantRevokeSchema>;

// Taking back a yes that names no conversation: the kind says which list, `what` which entry of it.
export const OwnerGrantRevokeSchema = z.object({
    kind: OwnerGrantKindSchema.describe("Which kind of owner-wide yes: a command policy line, an approved hook set, or an approved extension."),
    what: z.string().min(1).describe("The policy line, the hook set's digest, or the extension's id."),
});
export type OwnerGrantRevoke = z.infer<typeof OwnerGrantRevokeSchema>;

// Taking back what a managed stack may receive: the stack, from its repository, on its computer.
export const StackSecretsRevokeSchema = StackGrantRefSchema.extend({ kind: z.literal("stack") });
export type StackSecretsRevoke = z.infer<typeof StackSecretsRevokeSchema>;

export const GrantRevokeSchema = z.union([ConversationGrantRevokeSchema, OwnerGrantRevokeSchema, StackSecretsRevokeSchema]);
export type GrantRevoke = z.infer<typeof GrantRevokeSchema>;
