import { z } from "zod";
import { StackGrantRefSchema, StackGrantSchema } from "./stack-grants.js";

// The yeses still standing after the ask that got them: what each covers, how the Allowed list reads it, and how it is
// taken back. Each is a release inside somebody's access, never a widening of it.

// Who a yes the owner's guardrails gave without a card is recorded as (`capabilities.extensions` and `capabilities.proposals` allowed), so the list where a yes is taken back says so.
export const GUARDRAILS_APPROVER = "guardrails";

// One yes (the daemon's grants/grants.ts, which names each kind). `kind` is open: a reader lists one it does not know by
// what it says, and it is taken back by its id like any other.
export const StandingGrantSchema = z.object({
    id: z.string().describe("What taking it back names."),
    kind: z
        .string()
        .describe(
            "What it lets go unasked. Of one conversation: auto-approve, everything, install, secret, tool, rule, release. Of the whole sandbox: command-policy, hook-set, extension, stack.",
        ),
    conversationId: z.string().optional().describe("The conversation it was given to; absent for one that holds in every conversation."),
    what: z
        .string()
        .optional()
        .describe("The one thing it names: a secret, a tool, a rule's identity, a released credential, a policy line, a hook set's digest, an extension's id."),
    capability: z.string().optional().describe("For a rule, the capability whose rule it is."),
    repo: z.string().optional().describe("For a stack, the repository that declares it."),
    stack: z.string().optional().describe("For a stack, its name."),
    device: z.string().optional().describe("For a stack, the computer it deploys to."),
    said: z.string().optional().describe('For a rule, the request in a person\'s words, as the card put it: "GET api.github.com/repos/x with GitHub".'),
    covers: z.array(z.string()).optional().describe("Everything a yes to many reaches: a set's hooks and MCP servers, an extension's powers, a stack's secrets, by name."),
    at: z.number().describe("When it was given, in milliseconds."),
    by: z.string().optional().describe("Who gave it: `guardrails` when the owner's guardrails did, without a card; absent where it is not recorded."),
});
export type StandingGrant = z.infer<typeof StandingGrantSchema>;

// What tells one yes from another: the daemon derives its id from exactly these.
export type GrantIdentity = Pick<StandingGrant, "kind" | "conversationId" | "what" | "capability" | "repo" | "stack" | "device">;

/* THE SAME YESES AS AN EDITOR FROM BEFORE `grants` READS THEM (2026-12-27): by conversation, and those of the whole sandbox
   in lists of their own. Sent beside it, and never added to. */

// A credential gateway card's "Allow requests like this with <name> in this conversation".
export const BrokerRulePassSchema = z.object({
    capability: z.string().describe("The capability whose rule asked, by id."),
    rule: z.string().describe("The rule's own identity (its content), so an edited rule is a different one and asks again."),
    said: z.string().describe('The request in a person\'s words, as the card put it: "GET api.github.com/repos/x with GitHub".'),
});

export const ConversationGrantSchema = z.object({
    installs: z
        .boolean()
        .default(false)
        .describe("Whether its own dependency installs run without asking, where the owner's setting would otherwise ask first."),
    secrets: z.array(z.string()).default([]).describe("Secrets whose host guard it may send past without asking, by registry name."),
    tools: z.array(z.string()).default([]).describe("Tools it may call without asking, by the runtime's name for each."),
    everything: z
        .boolean()
        .default(false)
        .describe("Whether every request an allow-once could settle is allowed without asking, until somebody takes it back."),
    autoApprove: z
        .boolean()
        .default(false)
        .describe("Whether every permission it or a subagent it starts asks for is approved without asking, the owner's hard rules included."),
    rules: z
        .array(BrokerRulePassSchema)
        .default([])
        .describe("Credential gateway rules that no longer ask before its requests, each with the words a person allowed it in."),
    updatedAt: z.number().describe("When it last changed, in milliseconds."),
    by: z.string().optional().describe("Who last allowed something here."),
});

export const OWNER_GRANT_KINDS = ["command-policy", "hook-set", "extension"] as const;
export const OwnerGrantKindSchema = z.enum(OWNER_GRANT_KINDS);

export const OwnerGrantSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("command-policy"),
        line: z.string().describe("The policy line the judge reads, exactly as it was accepted on the card."),
        at: z.number().describe("When it was allowed, in milliseconds."),
        by: z.string().optional().describe("Who allowed it, off the verified reply."),
    }),
    z.object({
        kind: z.literal("hook-set"),
        digest: z.string().describe("The set's fingerprint, what taking it back names."),
        hooks: z.array(z.string()).describe("Each hook and MCP server in the set in the daemon's words: when it runs and what it runs."),
        at: z.number().describe("When it was approved, in milliseconds."),
        by: z.string().optional().describe("Who approved it: `guardrails` when the owner's guardrails did, without a card; absent for the owner's own press."),
    }),
    z.object({
        kind: z.literal("extension"),
        id: z.string().describe("The extension, by its publisher.name id."),
        powers: z.array(z.string()).describe("What it was approved to do, one power per entry."),
        at: z.number().describe("When it was approved, in milliseconds."),
        by: z.string().optional().describe("Who approved it: `guardrails` when the owner's guardrails did, without a card; absent for the owner's own press or a land."),
    }),
]);

export type OwnerGrant = z.infer<typeof OwnerGrantSchema>;

export const StandingGrantsSchema = z.object({
    // `grants` ships after v1.480.0, in a release not yet tagged to name here.
    grants: z.array(StandingGrantSchema).optional().describe("Every yes still standing, newest first. Absent from a sandbox older than the list."),
    conversations: z.array(
        ConversationGrantSchema.partial({ updatedAt: true }).extend({
            conversationId: z.string(),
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
    stacks: z
        .array(StackGrantSchema)
        .optional()
        .describe("Managed stacks let receive secrets, newest first. Absent from a sandbox older than the list."),
});
export type StandingGrants = z.infer<typeof StandingGrantsSchema>;

/* TAKING ONE BACK: by its id; or, from an editor older than the ids, by what it covers, which names the same yes. */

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

export const OwnerGrantRevokeSchema = z.object({
    kind: OwnerGrantKindSchema.describe("Which kind of owner-wide yes: a command policy line, an approved hook set, or an approved extension."),
    what: z.string().min(1).describe("The policy line, the hook set's digest, or the extension's id."),
});

export const StackSecretsRevokeSchema = StackGrantRefSchema.extend({ kind: z.literal("stack") });

export const GrantRevokeSchema = z.union([
    StandingGrantSchema.pick({ id: true }),
    ConversationGrantRevokeSchema,
    OwnerGrantRevokeSchema,
    StackSecretsRevokeSchema,
]);
export type GrantRevoke = z.infer<typeof GrantRevokeSchema>;
