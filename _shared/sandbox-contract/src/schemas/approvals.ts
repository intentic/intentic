// approvals: things the agent prepared and may not do until the owner says yes (.intentic/config/approvals/<id>.json)
import { z } from "zod";
import { type MessageCount, postLength } from "../policy/post-length.js";
import { PasskeyCosignSchema } from "../protocol/s2s/passkey-cosign.js";
import { AgentRunPickSchema } from "./agent-run-pick.js";
import { entryId } from "./internal.js";
import { AuthenticationResponseSchema } from "./system.js";

// One queue for anything that needs a yes-click before a machine carries it out and records the outcome: an envelope
// (who, when, status, result) plus a kind-specific payload, a discriminated union. Excludes a facts inbox and a hold a
// running turn is blocked on. One JSON file per approval; the agent writes it, the daemon administers it.

export const ApprovalKindSchema = z.enum(["post", "action"]);
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;

// proposed (agent) → approved (owner) → running (set before acting, so a dead turn can't double-act) → done | failed | blocked.
// Reject deletes the file; retry re-approves a failed one. `blocked` (2026-12-22) is a run a person has to clear the way
// for (a login page, a passcode): nothing went out, and going on is the same re-approval once they have.
export const ApprovalStatusSchema = z.enum(["proposed", "approved", "running", "done", "failed", "blocked"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

// A try that came to nothing, filed when the item is carried out again. Until 2026-12-30 the next run wrote over it, so a
// release that failed on a different test three times running read each time as one failure nobody had seen before.
export const FailedTrySchema = z.object({
    startedAt: z.number().optional().describe("When it started, in milliseconds."),
    finishedAt: z.number().optional().describe("When it stopped, in milliseconds."),
    error: z.string().optional().describe("Why it stopped, as it was told then."),
    report: z.string().optional().describe("What that run left for whoever puts it right."),
    conversationId: z.string().optional().describe("The conversation that carried it out."),
});
export type FailedTry = z.infer<typeof FailedTrySchema>;

// The envelope, spread into every variant (zod's discriminated union wants flat objects): a variant's own fields sit
// beside these, not under a `payload` key, so the file an agent writes stays one level deep.
const envelope = {
    // Whose name it acts under, required for anything needing a login; never guessed by the daemon.
    actsAs: entryId
        .optional()
        .describe(
            "Whose name it acts under. Needed for anything that requires being logged in, because an unwatched turn naming nobody is allowed no account at all. Never guessed: one site can be connected five times over, and picking for you means picking wrong in public with no undo.",
        ),
    // Epoch ms, the at/nextRun convention; an approved item with none is scheduled a short hold ahead by the daemon.
    scheduledAt: z
        .number()
        .optional()
        .describe(
            "When it should happen, in milliseconds. An agent may propose without one and you set it when approving; an approved item with no time goes after a short countdown you can still stop.",
        ),
    // Defaults to "proposed"; every bookkeeping field here is optional so a well-formed write never lands in `invalid`.
    status: ApprovalStatusSchema.default("proposed").describe(
        "Where it is: proposed by the agent, approved by you, being carried out, done, failed, or blocked on something only you can clear. Rejecting is deleting it; retrying a failed one, or going on with a blocked one, is approving it again.",
    ),
    createdAt: z.number().optional().describe("When it was written, in milliseconds."),
    // Stamped with status "running"; distinguishes a run under way from one whose turn died mid-flight, which the due
    // time alone can't.
    startedAt: z
        .number()
        .optional()
        .describe(
            "When it started being carried out, in milliseconds. Needed to tell a run that is under way from one whose turn died mid-flight, which the scheduled time cannot.",
        ),
    // Stamped with status "running" beside it (2026-12-25): whether that run is still under way, or kept to be sent again
    // once there is memory, is asked of its conversation, never guessed from `startedAt` alone.
    conversationId: z.string().optional().describe("The conversation carrying it out, for an item an agent turn carries out."),
    finishedAt: z.number().optional().describe("When it was done, in milliseconds."),
    // What came back, when something did; a URL renders as a link, anything else as the plain sentence it is.
    result: z
        .string()
        .optional()
        .describe(
            "What came back, when something did: the post's own address, a confirmation number. The one thing a finished item can offer that reading it cannot.",
        ),
    error: z
        .string()
        .optional()
        .describe("Why it failed, or what you have to clear before it can go on, written as a sentence for a person to read rather than as a code."),
    // (2026-12-30) Apart from `error`, which held both: the run's findings for the next agent were the card's whole face.
    report: z
        .string()
        .optional()
        .describe(
            "What whoever puts a failure right needs, as Markdown: addresses, logs, measurements. Kept folded on the card, and handed to the agent put on it.",
        ),
    earlier: z
        .array(FailedTrySchema)
        .optional()
        .describe("The tries before the last one, oldest first. The queue files each as the item is carried out again; an agent never writes it."),
};

/* A POST, the first kind: words that go out in public under the owner's name and cannot be recalled. */
export const PostApprovalSchema = z.object({
    kind: z.literal("post").describe("A post to publish somewhere."),
    // Bare string, not an enum, so a new platform needs no contract change.
    platform: z
        .string()
        .min(1)
        .describe("Where it should go. A plain name, so a new site needs no change here; an unknown one simply fails when it tries to post."),
    content: z.string().min(1).describe("The post itself."),
    // Reddit posts / YouTube uploads need one.
    title: z.string().optional().describe("A title, where the site wants one."),
    // A community/channel, or the URL of what this replies to; on Reddit, a thread vs a comment permalink is the room
    // vs the person.
    target: z
        .string()
        .optional()
        .describe(
            "Where on the site: a community, a channel. Or the address of the thing this replies to, in which case it is a reply, and on some sites the difference between a thread's address and one comment's is the difference between talking to the room and answering the person.",
        ),
    // Workspace-relative attachment paths, e.g. ".intentic/config/approvals/media/chart.png".
    media: z.array(z.string()).optional().describe("Anything to attach, as workspace paths."),
    ...envelope,
});
export type PostApproval = z.infer<typeof PostApprovalSchema>;

// Anything else the agent shouldn't do unasked (a booking, a purchase, a deletion). `summary`/`details` are for the
// owner; `instructions` is what the agent tells its future self, since the executing turn is fresh and has none of this
// conversation.
export const ActionApprovalSchema = z.object({
    kind: z.literal("action").describe("Something the agent will do once you say so."),
    summary: z.string().min(1).max(200).describe("What will happen, in one line: the row's headline and the confirm dialog's item."),
    // Markdown; everything the owner needs to see to say no, not just yes.
    details: z.string().optional().describe("The specifics, as Markdown: everything you would want to see before saying yes."),
    // Written for the fresh turn that executes it: names files and ids rather than "do what we discussed".
    instructions: z
        .string()
        .min(1)
        .describe(
            "What to do once approved, written for the fresh turn that will do it: names, ids and steps, since it has none of this conversation.",
        ),
    // Written by a connection's own command when it holds an act (e-urzad's office acts), never by hand. Part of what
    // the yes pins, like every field but the bookkeeping, so an item edited after the yes no longer matches it.
    performer: z
        .object({
            extension: z.string().min(1).describe("The extension that carries it out, by its publisher.name (\"intentic.e-urzad\")."),
            digest: z
                .string()
                .regex(/^[0-9a-f]{64}$/)
                .describe("The SHA-256 of exactly what it will do, which the extension recomputes before acting and refuses on any difference."),
            action: z
                .string()
                .optional()
                .describe("Which outward action it is, as the guardrails name it (`imap.message.send`): one set to never after your yes is still refused."),
        })
        .optional()
        .describe(
            "Who carries this out instead of an agent turn: once you approve it, the sandbox hands it to that extension's backend, which acts only if what it holds still matches the digest. Written by the extension's own command when it holds an act; an item written by hand never needs one.",
        ),
    // (2026-11-28) Written by whoever files the item (the performer extension), never by hand, and part of what the yes
    // pins. The daemon refuses a `required` item approved without a passkey; the performer re-checks what it is handed
    // (`ApprovedAction.cosign`), since a turn can write this file before anyone approves it.
    cosign: z
        .enum(["offered", "required"])
        .optional()
        .describe(
            "Whether approving it with a passkey is offered, or required: the sandbox then keeps the passkey's signature over exactly what is approved and hands it to the extension carrying it out, which anyone can check later. Only an item naming a `performer` takes one.",
        ),
    ...envelope,
});
export type ActionApproval = z.infer<typeof ActionApprovalSchema>;

// The on-disk file body, whichever kind it is.
export const ApprovalSchema = z.discriminatedUnion("kind", [PostApprovalSchema, ActionApprovalSchema]);
export type Approval = z.infer<typeof ApprovalSchema>;

// The list row / upsert input: the file body plus its filename id.
const withId = { id: entryId.describe("The approval's id.") };
export const PostApprovalSummarySchema = PostApprovalSchema.extend(withId);
export type PostApprovalSummary = z.infer<typeof PostApprovalSummarySchema>;
export const ActionApprovalSummarySchema = ActionApprovalSchema.extend(withId);
export type ActionApprovalSummary = z.infer<typeof ActionApprovalSummarySchema>;
export const ApprovalSummarySchema = z.discriminatedUnion("kind", [PostApprovalSummarySchema, ActionApprovalSummarySchema]);
export type ApprovalSummary = z.infer<typeof ApprovalSummarySchema>;

/* LANES (2026-12-22). Four approved X messages came due seconds apart, so four turns drove one signed-in browser at once,
 * and each met the same passcode screen and failed by itself. Items that go out through the same login are one lane: one
 * turn works a lane at a time, and while one of its items is blocked on a person, the rest wait behind it. */

// What an item shares with others: a role's posts on one platform, or a role's actions. An item naming nobody holds no
// login, and one its extension carries out drives no browser, so neither shares anything.
const laneOf = (item: ApprovalSummary): string | undefined => {
    if (item.actsAs === undefined) {
        return undefined;
    }
    if (item.kind === "post") {
        return JSON.stringify(["post", item.platform.toLowerCase(), item.actsAs]);
    }
    return item.performer === undefined ? JSON.stringify(["action", item.actsAs]) : undefined;
};

/** The item an approved one waits behind, or undefined where nothing holds it: its lane's running or blocked item. */
export const waitsBehind = (item: ApprovalSummary, items: readonly ApprovalSummary[]): ApprovalSummary | undefined => {
    const lane = item.status === "approved" ? laneOf(item) : undefined;
    return lane === undefined
        ? undefined
        : items.find((other) => other.id !== item.id && (other.status === "running" || other.status === "blocked") && laneOf(other) === lane);
};

/** The blocked items, one group per lane: what stopped them is one thing to clear, so a person is asked once per group. */
export const blockedGroups = (items: readonly ApprovalSummary[]): readonly (readonly [ApprovalSummary, ...ApprovalSummary[]])[] => {
    const groups = new Map<string, [ApprovalSummary, ...ApprovalSummary[]]>();
    for (const item of items.filter((entry) => entry.status === "blocked")) {
        const key = laneOf(item) ?? item.id;
        const group = groups.get(key);
        if (group === undefined) {
            groups.set(key, [item]);
        } else {
            group.push(item);
        }
    }
    return [...groups.values()];
};

// (2026-11-28) What `upsert` takes: an item as the owner wants it, and for an action being approved, optionally the
// passkey assertion that co-signs the yes (the browser's `PublicKeyCredential.toJSON()` over the challenge
// `passkeyOptions` answered). Never written into the item: the daemon verifies it, and keeps the co-signature
// (PasskeyCosignSchema) with the recorded yes, off the workspace.
export const ApprovalUpsertSchema = z.discriminatedUnion("kind", [
    PostApprovalSummarySchema,
    ActionApprovalSummarySchema.extend({
        passkey: AuthenticationResponseSchema.optional().describe(
            "Your passkey's assertion over this item's challenge (POST /approvals/{id}/passkey), when approving it with a passkey. Required for an item whose `cosign` is `required`.",
        ),
    }),
]);
export type ApprovalUpsert = z.infer<typeof ApprovalUpsertSchema>;

// (2026-11-28) The WebAuthn request options for co-signing one action with a passkey, in the JSON form
// `PublicKeyCredential.parseRequestOptionsFromJSON` takes: the challenge is the approval's own
// (protocol/s2s/passkey-cosign.ts `cosignChallenge`), and only the signed-in person's own passkeys are allowed.
export const ApprovalPasskeyOptionsSchema = z.object({
    rpId: z.string(),
    challenge: z.string().describe("base64url of SHA-256 over this sandbox, this item and its performer's digest."),
    timeout: z.number(),
    userVerification: z.literal("required"),
    allowCredentials: z.array(z.object({ type: z.literal("public-key"), id: z.string(), transports: z.array(z.string()).optional() })),
    available: z.boolean().describe("Whether you hold a passkey on this sandbox to answer with; false means add one first, from Access."),
});
export type ApprovalPasskeyOptions = z.infer<typeof ApprovalPasskeyOptionsSchema>;

// (2026-11-28) The co-signature a yes was given with, as the sandbox keeps it and hands it on.
export { PasskeyCosignSchema };

/* POST LIMITS (2026-12-28). A post past its platform's limit was shown as too long and could be approved all the same, so the
 * yes was spent on something the site then refused. Where the card declares how its platform counts (`channel.messageCount`),
 * the daemon refuses that yes, and says here what it holds each post to, so a board can say so before the press. */
export const PostLimitSchema = z.object({
    limit: z.number().int().describe("The longest this post may be, from the account it goes out as."),
    count: z.enum(["weighted"]).describe("How the platform counts it: a link as 23, an emoji or an East Asian letter as 2."),
    account: entryId
        .optional()
        .describe(
            "The connected account holding it to that limit, where the platform lets some accounts post longer and this one's card does not say it is one of them. Absent when nothing on an account's card would raise it.",
        ),
});
export type PostLimit = z.infer<typeof PostLimitSchema>;

export { type MessageCount, postLength };

/** Whether these words are past the limit, which is a yes the daemon refuses. */
export const pastLimit = (content: string, held: PostLimit): boolean => postLength(content, held.count) > held.limit;

/* A FAILURE IS PUT RIGHT, NOT ONLY TRIED AGAIN (2026-12-30). Retry was the one way on from a failure, and it carries the same
 * instructions out with nothing changed. An agent can be put on the cause instead, and while one is on it the item waits on
 * nobody: it leaves what the reader is asked, and comes back once that agent is through. */
export const ApprovalFixSchema = z.object({
    conversationId: z.string().describe("The conversation the agent works in."),
    ongoing: z.boolean().describe("Whether it is still on it: working, waiting, or holding a fix to review. The item asks nothing of anyone meanwhile."),
    stance: z.enum(["working", "needs-you", "ready", "landed", "waiting", "ended"]).describe("How it stands."),
    label: z.string().describe("The same in a word or two, in English."),
    hint: z.string().describe("Why it stands so, in English."),
    said: z.string().optional().describe("The code those words go by, for a view that says them in another language."),
    failure: z.string().optional().describe("Why the agent itself failed, in its provider's words."),
    files: z.number().optional().describe("How many changed files it left on its branch, where it ended without a fix."),
});
export type ApprovalFix = z.infer<typeof ApprovalFixSchema>;

/** Whether somebody is on what stopped it, so it waits on no one until they are through. */
export const beingFixed = (item: Pick<ApprovalSummary, "id" | "status">, fixes: Readonly<Record<string, ApprovalFix>> | undefined): boolean =>
    item.status === "failed" && fixes?.[item.id]?.ongoing === true;

/** Whether an agent can be put on it: an action an agent carried out. A post is put right by its words, on its card. */
export const fixable = (item: ApprovalSummary): boolean =>
    item.status === "failed" && item.kind === "action" && item.performer === undefined && item.conversationId !== undefined;

// What the button was pressed with, as every press on a problem says it (protocol/raw/extension-problems.ts).
export const ApprovalFixPressSchema = z.object({
    id: entryId.describe("Which approval."),
    mode: z.enum(["continue", "start-over"]).optional().describe("What to do with an agent that was on it before. Absent carries on with it."),
    pick: AgentRunPickSchema,
    sendAt: z.number().int().positive().optional(),
    sendAtReopen: z.boolean().optional(),
});
export type ApprovalFixPress = z.input<typeof ApprovalFixPressSchema>;
export const ApprovalFixStartedSchema = z.object({ conversationId: z.string().describe("The conversation of the agent now on it, or already on it.") });

// (2026-12-30) Which chat a prepared item came from, so its card leads back to the work behind it.
export const ApprovalMakerSchema = z.object({
    conversationId: z.string().describe("The conversation that prepared it."),
    title: z.string().optional().describe("What that conversation is called. Absent for one without a name, or whose name is kept private."),
});
export type ApprovalMaker = z.infer<typeof ApprovalMakerSchema>;

// Filenames that failed to parse; agent-written files are a trust boundary, so these are surfaced, not silently
// dropped.
export const ApprovalsListSchema = z.object({
    approvals: z.array(ApprovalSummarySchema).describe("The queue."),
    invalid: z
        .array(z.string())
        .describe(
            "Files that could not be read at all, or name a kind this daemon does not know. Listed rather than skipped, because an agent writes these files directly and a malformed one would otherwise never run and never say why.",
        ),
    postLimits: z
        .record(z.string(), PostLimitSchema)
        .optional()
        .describe(
            "What each post still to go out is held to, by its id, where the platform's own count is known: approving one past it is refused. A post not named here has no limit that refuses it.",
        ),
    fixes: z
        .record(z.string(), ApprovalFixSchema)
        .optional()
        .describe("The agent put on what stopped a failed item, by the item's id. An item not named here has had none since it last failed. Absent from a sandbox that cannot put one on it."),
    madeIn: z
        .record(z.string(), ApprovalMakerSchema)
        .optional()
        .describe(
            "The conversation that prepared each item, by the item's id, as the sandbox read it from the workspace's history rather than from the item. An item not named here was written by a person, by a conversation that is gone, or by one you may not read.",
        ),
});
export type ApprovalsList = z.infer<typeof ApprovalsListSchema>;
// entryId, not a bare string: the id becomes a filename under .intentic/config/approvals/.
export const ApprovalIdParamSchema = z.object({ id: entryId.describe("Which approval.") });

/* WORKSPACE HOOKS: what Claude Code would run on a turn from its settings files and skill or subagent definitions, and the
 * MCP servers the project's own files would start with it, held off until the owner approves that exact set by its digest. Never a workspace file: whoever can write the hooks must not
 * also be able to write their yes, so the record lives with the daemon and only the owner's routes below move it. */

const hookDigest = z.string().regex(/^[0-9a-f]{64}$/);

export const SettingsHookSchema = z.object({
    source: z
        .enum(["user", "project", "plugin"])
        .describe(
            "Whose configuration declares it: the sandbox's own (~/.claude), the workspace's (.claude/ in the project), or a Claude Code plugin the turn loads.",
        ),
    plugin: z.string().optional().describe("The plugin that declares it, by the name the request's plugin list gives it. Present only for a plugin's hook."),
    declaredIn: z
        .string()
        .optional()
        .describe(
            "The skill, subagent or command whose frontmatter declares it, or the file that declares an MCP server, spelled like a script path. Absent when it comes from the settings.json of its source.",
        ),
    event: z
        .string()
        .describe(
            "When it runs, in Claude Code's own words: before a tool, after one, when a prompt is sent, when a session starts. `McpServer` for an MCP server the project's own file (.mcp.json, .cursor/mcp.json) starts with every turn.",
        ),
    matcher: z.string().optional().describe("Which tools it is limited to, when it is limited at all. For an MCP server, its name."),
    type: z
        .string()
        .describe(
            "What kind of hook it is: a shell command, an address it calls, a prompt it asks a model, or a module: a plugin's code that runs inside Claude Code itself. For an MCP server, how it is reached: `stdio`, `http`, `sse`.",
        ),
    run: z
        .string()
        .describe("Exactly what it runs: the command line, the address, the prompt. A value an MCP server's entry writes out for a variable or a header is left out as `…`."),
});
export type SettingsHook = z.infer<typeof SettingsHookSchema>;

// The event of an MCP server's row, which has none of its own.
export const MCP_SERVER_EVENT = "McpServer";
const SERVER_SAID = "MCP server ";

/** A row of a set on one line, as a list of many says it: when it runs, which tools it is limited to, and what it runs. */
export const hookSaid = ({ event, matcher, run }: SettingsHook): string =>
    event === MCP_SERVER_EVENT ? `${SERVER_SAID}${matcher ?? "*"}: ${run}` : `${event}${matcher === undefined ? "" : ` (${matcher})`}: ${run}`;

/** Whether such a line is an MCP server's. */
export const saysServer = (line: string): boolean => line.startsWith(SERVER_SAID);

export const HookScriptSchema = z.object({
    path: z
        .string()
        .describe(
            "A file one of the hooks runs, spelled the way the hook names it: inside the workspace as $CLAUDE_PROJECT_DIR/…, under the home directory as ~/…, otherwise absolute.",
        ),
    sha256: z
        .string()
        .describe(
            "Its contents when the hooks were found. The approval covers these bytes, so editing the file asks again, the same as editing the command would.",
        ),
});
export type HookScript = z.infer<typeof HookScriptSchema>;

export const HookModuleSchema = z.object({
    path: z.string().describe("The plugin's hooks module, as its hooks.json names it."),
    hooks: z
        .array(z.string())
        .describe("The moments it acts on, in Claude Code's own words: a tool call, a prompt being sent, the system prompt being put together. Empty when it could not be read."),
    calls: z
        .array(z.string())
        .describe(
            "What it reaches for while it runs, as Claude Code names its methods: starting programs, network requests, reading and writing files. Empty when it could not be read, or when it reaches for nothing.",
        ),
    unreadable: z
        .string()
        .optional()
        .describe("Why the sandbox could not tell what the module does. The approval still covers its code byte for byte. Present only when that is the case."),
});
export type HookModule = z.infer<typeof HookModuleSchema>;

export const HookPluginSchema = z.object({
    name: z.string().describe("The plugin, as the sandbox lists it: the connection, extension or role that brought it, or the name settings enable it under."),
    from: z
        .enum(["plugin", "extension", "role", "skills", "settings"])
        .describe(
            "What brought it into the turn: a plugin connection, an extension, a role's kit, a plugin folder among Claude Code's skills, or Claude Code's own settings enabling it.",
        ),
    source: z
        .enum(["user", "project"])
        .optional()
        .describe("Which settings enable it or hold it, the sandbox's own or the workspace's. Present only for a plugin settings or a skills folder bring in."),
    dir: z.string().optional().describe("Where its files were read. Absent for one settings enable that this sandbox has not installed."),
    module: HookModuleSchema.optional().describe("Its hooks module, code that runs inside Claude Code with everything the agent's session holds. Absent when it has none."),
});
export type HookPlugin = z.infer<typeof HookPluginSchema>;

export const HookMarketplaceSchema = z.object({
    source: z.enum(["user", "project"]).describe("Whose settings add it: the sandbox's own or the workspace's."),
    name: z.string().describe("The marketplace's name in those settings."),
    location: z.string().describe("Where Claude Code fetches it from, as the settings spell it."),
});
export type HookMarketplace = z.infer<typeof HookMarketplaceSchema>;

export const HookRequestSchema = z.object({
    digest: hookDigest.describe(
        "The set's fingerprint: every hook and MCP server as declared plus the bytes of every file they run. Approving it approves exactly this, and nothing that differs from it by a character.",
    ),
    seenAt: z.number().describe("When a turn first found this set, in milliseconds."),
    conversationId: z.string().optional().describe("The conversation whose turn found it, when one did."),
    hooks: z
        .array(SettingsHookSchema)
        .describe(
            "Every hook and project MCP server in the set. Until it is approved, turns start with only the sandbox's own MCP servers and run with every hook the agent would load off, unless these very hooks were approved before the servers beside them were there.",
        ),
    scripts: z.array(HookScriptSchema).describe("The files those hooks and servers run by name, and a plugin module's code, which the approval pins byte for byte."),
    plugins: z
        .array(HookPluginSchema)
        .optional()
        .describe("The plugins whose hooks or modules are in the set, and those Claude Code's settings enable. Absent when none is."),
    marketplaces: z
        .array(HookMarketplaceSchema)
        .optional()
        .describe("Plugin marketplaces Claude Code's settings add, which it may install enabled plugins from. Absent when none is."),
    dismissed: z
        .boolean()
        .optional()
        .describe("Kept off on purpose: no longer counted as waiting, and still approvable. Present only when it was dismissed."),
});
export type HookRequest = z.infer<typeof HookRequestSchema>;

export const HookRequestsSchema = z.object({
    requests: z.array(HookRequestSchema).describe("Hook sets waiting for a yes, newest first, then the dismissed ones."),
    ledgerUnreadable: z
        .boolean()
        .optional()
        .describe(
            "The record of what was approved could not be read, so no settings-file hook runs anywhere until a set is approved again. Present only when that is the case.",
        ),
});
export type HookRequests = z.infer<typeof HookRequestsSchema>;

export const HookDigestParamSchema = z.object({ digest: hookDigest.describe("Which hook set, by its fingerprint.") });
