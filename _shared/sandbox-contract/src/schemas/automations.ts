// automations: scheduled agent wake-ups (.intentic/config/automations.json)
import { z } from "zod";
import { AutomationTargetSchema } from "./automation-target.js";
import { AgentOriginSchema, ModelPinSchema } from "./agent.js";
import { entryId } from "./internal.js";
import { IssuesConfigSchema } from "./issues.js";
import { RevisionSchema } from "./revisions.js";
import { ZoneSchema } from "../time/zone.js";
import { jobIdFor } from "../models/job-ids.js";
import { WorkspaceEventKindSchema } from "./automation-events.js";
import { WatchKindSchema, WatchSourceSchema } from "./watch-sources.js";
import { WebhookSenderPathSchema, WebhookSignatureSchema } from "./webhook-calls.js";
export { WorkspaceEventKindSchema, WorkspaceEventSchema, type WorkspaceEventKind, type WorkspaceEvent } from "./automation-events.js";
export { WEBHOOK_SIGNATURE_SCHEMES, type WebhookSignature, WebhookSignatureSchema, type WebhookSignatureScheme, WebhookSignatureSchemeSchema } from "./webhook-calls.js";
// An automation wakes the agent: the daemon fires each enabled one on its trigger, runs the optional guard command
// (non-zero exit skips the wake), then runs one turn with the prompt. The manifest is user config; run history is
// daemon-recorded.

// schedule: fires on its cron. Moments missed while the sandbox was down fire once, late, as the daemon starts, however
// many there were: a recurring wake is owed its work, not a backlog
// once: fires a single time at `at`, then retires itself (the daemon switches it off as it fires). A fire missed while
// the sandbox was down still lands, late, on the next poll
// event: fires when an external system POSTs /automations/{id}/fire; its auth token lives outside the manifest
// (.intentic/secrets/doors.json), never in this versioned, widely-readable file
// `signature` additionally requires the provider's own signature, its secret named, not held, here; a signed
// webhook also drops a redelivery of a call it already took (src/automations/fire/webhook-signature.ts)
// listener: fires from a realtime source's own connection (an extension's gateway), no cron, no token, never reachable
// via /fire. `channelId`/`eventType`/`mentioned` narrow it; absent means unfiltered. `provider`/`eventType` are open
// strings validated at upsert against installed extensions' declared vocabulary
// webchat: the exception with no gateway; a widget POSTs to /webchat/<id>/message, and its abuse boundary is
// allowedOrigins plus a rate limit, since no secret can live in a browser
// ci: the daemon's own pipeline receiver; `channelId` is the workspace repo, `branch` narrows further since a fleet
// pushes one branch per agent
// workspace: fires from the sandbox's own codebase (WorkspaceEventKindSchema)

export const LISTENER_DELAY_MIN_MINUTES = 20;
export const LISTENER_DELAY_MAX_MINUTES = 24 * 60;

export const TriggerSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("schedule").describe("On a clock."),
        cron: z.string().min(1).describe("When, in cron notation."),
        // A cron is a WALL-CLOCK RULE: "43 20 * * *" is not a moment, it is 20:43 on some clock, and which clock is
        // not written in it. The composer sends the reader's own zone here; absent, the sandbox's `timezone` setting
        // answers, and absent that, UTC. Stored per automation rather than only globally so one chore can keep a
        // colleague's hours, or a market's, without moving everything else.
        tz: ZoneSchema.optional().describe(
            "Which clock the times in the cron mean, as a zone name like Europe/Warsaw. Leave it out to use the sandbox's own setting, which is what you want unless this one chore belongs to a different place.",
        ),
        // Fires only once at least this many other sessions have started since this automation's last wake; a due run
        // short of that is recorded as skipped.
        afterSessions: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Fire only once at least this many new sessions have been run since the last wake. A due run short of that is skipped, and says how far off it is."),
    }),
    z.object({
        kind: z.literal("once").describe("At one moment, and then never again."),
        // An absolute instant, not a wall-clock time plus a zone: the composer resolves the reader's own clock at save,
        // so a reminder set for 3pm in Warsaw fires at that instant whatever the sandbox's own zone is.
        at: z
            .number()
            .int()
            .positive()
            .describe("The moment it fires, in milliseconds. An absolute instant, so it means the same thing wherever the sandbox runs."),
    }),
    z.object({
        kind: z.literal("event").describe("When something calls its webhook."),
        // Calls per UTC day across every caller; absent falls back to FIRE_DAILY_MAX_DEFAULT, never uncapped.
        dailyMax: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("How many webhook calls a day may wake the agent, across every caller. Absent is a modest default rather than unlimited."),
        // Added 2026-11-24, optional: a webhook that also proves its sender. The secret's VALUE stays in the sandbox's
        // secrets store (never this versioned file); only its name is kept here.
        signature: WebhookSignatureSchema.optional().describe(
            "Require the sender's own signature on every call, on top of the webhook's token, and drop redeliveries of a call already taken. Absent accepts any call that carries the token.",
        ),
        // Added 2026-12-24, optional: a call signed by GitHub's scheme names its account without it.
        sender: WebhookSenderPathSchema.optional().describe("Where in the JSON body whoever caused the call is named, dots between the keys (`actor.email`), so one of them can be blocked. Absent for a call that names nobody."),
    }),
    z.object({
        kind: z.literal("listener").describe("When a message arrives from somewhere outside."),
        provider: z.string().min(1).describe("Which service to listen to."),
        channelId: z.string().min(1).optional().describe("Narrow it to one channel or thread."),
        eventType: z.string().min(1).optional().describe("Narrow it to one kind of event."),
        mentioned: z.boolean().optional().describe("Only when the agent is actually addressed, rather than on everything said in earshot."),
        // ci only: the git ref the pipeline ran on. Absent ⇒ every branch of the matched repos.
        branch: z
            .string()
            .min(1)
            .optional()
            .describe("Narrow it to one branch, for the sources that have branches. Absent means every branch of the repositories it matches."),
        // Shared by webchat and issues, the two gateway-less browser sources; one field since both ask the same
        // question of the same header.
        allowedOrigins: z
            .array(z.string())
            .optional()
            .describe("Which websites may reach the public endpoint, the chat widget's or the bug reporter's. Absent or empty admits nobody."),
        // (2026-11-26) Read by an extension's public door whose route declares `keyFromBrowsers`; until then the bug
        // intake's own setting (`issues.keyFromBrowsers`), moved here by the automations file's conversion.
        keyFromBrowsers: z
            .boolean()
            .optional()
            .describe("Let a browser on a site you did not list in with this automation's key, rather than only from a site you listed. Off unless you need it."),
        // (2026-12-27) Absent, the sandbox stays awake to hear it at once (`keepsAwake`). Set, it may sleep between two looks
        // at the source, woken for each (bootstrap/promised-wakes.ts). Refused at upsert for events lost while nobody
        // listens (`mayWait`). Its floor is a wake far enough off for the host to take the sleep: ic's longest alarm lead
        // and shortest sleep, and the machine agent's own quarter of an hour (memory-sleep.ts WAKE_SOON_MS), come before it.
        maxDelayMinutes: z
            .number()
            .int()
            .min(LISTENER_DELAY_MIN_MINUTES)
            .max(LISTENER_DELAY_MAX_MINUTES)
            .optional()
            .describe(
                "How many minutes a message may wait before the agent hears it, so a sandbox on your own computer can sleep in between and wake to look. Absent, it stays awake and hears each one at once. Only for events their service keeps until they are read, such as new mail.",
            ),
    }),
    // `repo` narrows to events whose span touches one workspace repo ("root" or a repo id); absent ⇒ any.
    z.object({
        kind: z.literal("workspace").describe("When something happens to the files or the repositories."),
        event: WorkspaceEventKindSchema.describe("Which happening."),
        repo: z.string().min(1).optional().describe("Narrow it to one repository. Absent means any of them."),
    }),
]);
export type Trigger = z.infer<typeof TriggerSchema>;
export * from "./watch-sources.js";
export { type AutomationTarget, AutomationTargetSchema } from "./automation-target.js";
// `pass` (the default): every check that passes fires. `change`: a check fires only when what it saw differs from what
// it saw last time, and the first one only records where things stand, so a watch says when something moves rather
// than that it is still there.
export const FireOnSchema = z.enum(["pass", "change"]);
export type FireOn = z.infer<typeof FireOnSchema>;
// What the daemon remembers of a watch between checks (.intentic/records/automation-watch.json), and what the list
// shows under it. Values are kept whole up to a bound, so the next check can say what changed; whether anything changed
// is decided on the digest of the whole value, so a page longer than the bound is not "changed" on every check.
export const WatchStateSchema = z.object({
    armedAt: z.number().describe("When it was first checked, in milliseconds."),
    checkedAt: z.number().describe("When it was last checked, in milliseconds."),
    value: z.string().optional().describe("What the last passing check saw, cut to a bound. Absent until one has passed."),
    digest: z.string().optional().describe("sha256 of the whole of what the last passing check saw, before any cut."),
    // A watch edited to check something else starts over: what the old check saw says nothing about the new one.
    condition: z.string().optional().describe("Which check this state belongs to: a digest of the guard or source it was recorded for."),
    changedAt: z.number().optional().describe("When what it saw last changed, in milliseconds."),
    firedAt: z.number().optional().describe("When it last set something off, in milliseconds."),
    // Why the last check did not pass, when it did not.
    waiting: z.string().optional().describe("What the last check said when it did not pass: what it is still waiting for."),
});
export type WatchState = z.infer<typeof WatchStateSchema>;
// POST /automations/check: one source checked now, nothing remembered.
export const WatchCheckInputSchema = z.object({ source: WatchSourceSchema.describe("The source to check.") });
export const WatchCheckResultSchema = z.object({
    pass: z.boolean().describe("Whether the check passes now."),
    saw: z.string().describe("What it saw when it passed, or what it is still waiting for when it did not."),
});
export type WatchCheckResult = z.infer<typeof WatchCheckResultSchema>;
// The Visitor chat widget's settings, present only on `webchat` listener automations. Split into what the widget itself
// may read (public by construction) and what only the daemon may (turnstileSecret); GET /webchat/<id>/config serves the
// first group by naming it, never by omitting the second.
export const WebchatConfigSchema = z.object({
    // `public` admits anyone; `google` requires a verifiable Google ID token. Absent means public.
    access: z
        .enum(["public", "google"])
        .optional()
        .describe("Who may write to it. Absent means anyone, which is the anonymous support box it looks like."),
    // (2026-12-31) `person` starts no agent on a message: it waits on the Contacts page, and whoever runs the sandbox is
    // told. With `agentAfterSeconds` the agent answers once nobody has for that long; without, only when a person hands
    // it the chat. Its own clock, not the automation's `holdForSeconds`, which waits for the whole sandbox to be quiet and
    // which a person's answer does not end.
    answeredBy: z
        .enum(["agent", "person"])
        .optional()
        .describe("Who answers a visitor first. Absent means the agent, at once. With a person, no agent starts: the message waits on the Contacts page."),
    agentAfterSeconds: z
        .number()
        .int()
        .min(10)
        .max(86_400)
        .optional()
        .describe("With a person answering, how long a visitor waits before the agent answers instead. Absent means it never does unless somebody hands it the chat."),
    // Cosmetic: the typed name reaches the model as untrusted `displayName`, never as identity.
    requireName: z
        .boolean()
        .optional()
        .describe(
            "Ask a visitor for a name first. Cosmetic: the name is typed, so it reaches the model as something a stranger said, never as identity.",
        ),
    // `turnstile` needs Cloudflare's own keys; `pow` is a hashcash puzzle the daemon issues itself. Absent leaves the
    // origin allowlist and rate limit as the whole boundary.
    antiBot: z
        .enum(["turnstile", "pow"])
        .optional()
        .describe(
            "How to keep bots out: a third-party check that needs the site's own keys, or a puzzle the sandbox sets and the widget solves, so a site with no such account still has something. Absent leaves the site allowlist and the rate limit as the whole boundary.",
        ),
    turnstileSiteKey: z.string().optional().describe("The public half of those keys, which ships to the visitor's browser."),
    turnstileSecret: z.string().optional().describe("The private half, which the sandbox keeps and the widget never sees."),
    // The site's own client id, not ours: Google only issues a token to an authorized origin, and no client can list
    // every customer's domain.
    googleClientId: z
        .string()
        .optional()
        .describe(
            "The site's own sign-in client id. It cannot be ours: a sign-in is only issued to an approved origin, and no single client can list every customer's domain.",
        ),
    // Widget chrome; `accent` must be a hex colour, not any CSS colour, since the widget derives a scheme, a button
    // wash and a focus ring from its channels, and an unreadable value would leave half the accent missing.
    title: z.string().max(80).optional(),
    greeting: z.string().max(500).optional(),
    accent: z
        .string()
        .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "accent must be a hex colour, e.g. #e47100")
        .optional(),
    position: z.enum(["top-right", "top-left", "bottom-right", "bottom-left"]).optional(),
    // Two ceilings beyond the route's per-minute window, since a public endpoint's real exposure is cost, not rate:
    // `dailyMessageMax` (absent falls back to WEBCHAT_DAILY_MAX_DEFAULT) caps the automation per UTC day,
    // `conversationMessageMax` caps one visitor thread and stays uncapped by default.
    dailyMessageMax: z.number().int().positive().optional(),
    conversationMessageMax: z.number().int().positive().optional(),
    // How long a visitor thread resumes the same conversation before a new message starts a fresh one; absent uses the
    // daemon's own default.
    sessionTtlMinutes: z.number().int().positive().optional(),
    // The AI Act (Art. 50(1)) has a person told they are talking to an AI unless it is obvious. Absent means shown, since
    // a one-line label costs nothing and leaving it out is the decision that needs making on purpose.
    aiDisclosure: z
        .boolean()
        .optional()
        .describe("Tell visitors, in the panel, that the replies come from an AI. Absent means on."),
    aiDisclosureText: z
        .string()
        .max(300)
        .optional()
        .describe("Your own wording for that line. Absent uses the built-in one in the visitor's language."),
});
export type WebchatConfig = z.infer<typeof WebchatConfigSchema>;
// Default daily turn ceiling for an unconfigured Visitor chat: enough for real traffic, low enough to blunt a script.
export const WEBCHAT_DAILY_MAX_DEFAULT = 200;
// The widget wire: the shapes GET /webchat/<id>/config, GET .../challenge and POST .../message speak, living beside the
// config they derive from since the widget is a second client of this daemon. Imported as types only, so zod never
// reaches a visitor's browser.

// What the widget is told about itself, fully resolved daemon-side so it carries no fallback logic. Everything here is
// public by construction: it ships to any browser reaching the endpoint from an allowed origin.
export const WebchatPublicConfigSchema = z.object({
    automationId: z.string(),
    title: z.string(),
    greeting: z.string(),
    accent: z.string(),
    position: z.enum(["top-right", "top-left", "bottom-right", "bottom-left"]),
    access: z.enum(["public", "google"]),
    requireName: z.boolean(),
    // "off" is spelled out, not left absent, so a serialization bug can't silently read as "no challenge".
    antiBot: z.enum(["turnstile", "pow", "off"]),
    turnstileSiteKey: z.string().optional(),
    googleClientId: z.string().optional(),
    aiDisclosure: z.boolean(),
    aiDisclosureText: z.string().optional(),
    // Who a visitor may hear from: the agent, a person, or a person with the agent stepping in when nobody has.
    answeredBy: z.enum(["agent", "person", "either"]),
});
export type WebchatPublicConfig = z.infer<typeof WebchatPublicConfigSchema>;
// A proof-of-work challenge: find a nonce whose SHA-256 of `${salt}:${nonce}` starts with `difficulty` zero bits. One
// shape for every public door (Visitor chat, bug intake), and one matching solver, embed.ts.
export const PowChallengeSchema = z.object({ salt: z.string(), difficulty: z.number().int().positive() });
export type PowChallenge = z.infer<typeof PowChallengeSchema>;
// One visitor message; `conversationId` is the widget's own localStorage id, a thread key rather than a secret — the
// origin allowlist, challenge and rate limit are the gate. The polling route uses the same id schema.
export const WebchatConversationIdSchema = z.string().min(1).max(200);
export const WebchatThreadKeySchema = z.string().min(16).max(200);
export const WebchatMessageSchema = z.object({
    conversationId: WebchatConversationIdSchema,
    // (2026-12-31) The browser's own secret for the thread, minted with it: the first one a thread is written with is the
    // only one that reads or writes it after, since the conversation id also stands in the sandbox's logs and records.
    key: WebchatThreadKeySchema.optional(),
    content: z.string().min(1),
    // What the visitor typed as a name; never identity, tagged unverified for the model.
    displayName: z.string().max(200).optional(),
    // A Google ID token from the site's own client id, verified daemon-side against Google's JWKS.
    idToken: z.string().optional(),
    // The anti-bot answer, whichever kind the config asked for. Checked once per conversation, not per message.
    turnstileToken: z.string().optional(),
    powNonce: z.string().optional(),
    // What a widget loaded before 2026-12-31 sends of its own transcript. Read by nobody since: the sandbox keeps the
    // conversation itself, and a browser could write the agent's side of it.
    history: z
        .array(z.object({ author: z.string().optional(), content: z.string() }))
        .max(50)
        .optional(),
});
export type WebchatMessage = z.infer<typeof WebchatMessageSchema>;
// What GET /webchat/<id>/messages answers: the conversation past a cursor, as the sandbox keeps it, so a reloaded page
// draws it whole and a reply written after the stream closed (a person's, an agent's that started later) arrives. Reaching
// it needs an allowed origin and what that browser holds: the conversation id, and the thread's key once it has one.
export const WebchatPendingSchema = z.object({
    // Oldest first, so appending them to the log preserves the order they were written in. The visitor's own messages are
    // among them only for a widget that sent the thread's key, which is also the only one that reads `from`.
    replies: z.array(z.object({ seq: z.number(), at: z.number(), text: z.string(), from: z.enum(["visitor", "agent", "person"]).optional() })),
    // Send back as `after` next time. Can jump past the last reply returned, when older ones were trimmed away.
    cursor: z.number(),
    // What the visitor's last message is waiting on: a person to answer it, or the agent writing now.
    state: z.enum(["waiting", "writing"]).optional(),
});
export type WebchatPending = z.infer<typeof WebchatPendingSchema>;
// Who may talk to a listener automation, and as whom. Matched on the ids a provider vouches for (a Discord user id, a
// Slack member id, a WhatsApp number, an e-mail address) or the groups it reports (Discord role ids), never on a display
// name, which the sender chooses. A rule's `actsAs` means exactly what the automation's does: absent is no role,
// the full toolbox reaching no account, which is the whole agent an owner talks to themselves.
export const SenderRuleSchema = z
    .object({
        label: z.string().max(60).optional().describe("What to call these people on screen."),
        ids: z.array(z.string().min(1).max(200)).max(200).optional().describe("Sender ids, as the service names them, never display names."),
        groups: z
            .array(z.string().min(1).max(200))
            .max(50)
            .optional()
            .describe("Group ids the service reports on a sender, a Discord role. Only for a source whose messages carry them."),
        actsAs: entryId.optional().describe("Which role their wakes speak as. Absent is no role: the full toolbox, reaching no account."),
        // The service (schemas/services.ts) their wakes act as, in place of the automation's own: a narrower one for
        // strangers, a wider one for people the owner trusts. Never more than that service's steward may.
        runAs: entryId
            .optional()
            .describe("Which service their wakes act as, in place of the automation's own. Absent means the automation's own service."),
        // Tightens, never loosens: the automation's own `requireApproval` still holds everyone.
        requireApproval: z.boolean().optional().describe("Hold their wakes for a person, even when the automation itself does not."),
    })
    .refine((rule) => (rule.ids?.length ?? 0) + (rule.groups?.length ?? 0) > 0, { message: "a sender rule must name at least one id or group" });
export type SenderRule = z.infer<typeof SenderRuleSchema>;
// `others` is what a sender no rule names gets: today's behaviour (`allow`), the approvals queue (`hold`), or silence
// (`ignore`), which is the default the form writes since naming people is usually done to shut everyone else out.
export const SendersSchema = z.object({
    rules: z.array(SenderRuleSchema).max(50).describe("Walked in order; the first rule naming the sender decides."),
    others: z.enum(["allow", "hold", "ignore"]).describe("What a sender no rule names gets: the automation as configured, a hold for a person, or nothing at all."),
});
export type Senders = z.infer<typeof SendersSchema>;
export const AutomationSchema = z.object({
    id: entryId.describe("The automation's id."),
    trigger: TriggerSchema.describe("What sets it off: a schedule, an event in the workspace, a message arriving from outside, or a webhook."),
    // Runs in the workspace root before waking; exit 0 wakes, non-zero is recorded as "skipped". Sees
    // `AUTOMATION_PAYLOAD` when the trigger carried one.
    guard: z
        .string()
        .min(1)
        .optional()
        .describe(
            "A command run before the wake that decides whether there is anything to do. Skipped by the guard is often the most useful thing an automation can report. What it prints when it passes goes with the wake; $AUTOMATION_STATE names a file it may keep between runs, and $AUTOMATION_LAST holds what it printed last time it passed.",
        ),
    // The guard's alternative: a condition the daemon checks itself. Refused at upsert beside a guard, since two checks
    // would leave "what the check saw" meaning two things.
    source: WatchSourceSchema.optional().describe(
        "A ready-made check instead of a guard command: a web page, or a kind an enabled extension declares, like an npm package's version or a GitHub repository's newest release.",
    ),
    fireOn: FireOnSchema.optional().describe(
        "Fire on every passing check, or only when what the check saw changed since the last one. Absent means every passing check.",
    ),
    // Retirement, so a watch never outlives what it was for: `first-fire` switches it off as it fires, the way a one-time
    // wake retires; `expiresAt` switches it off at a deadline and says so.
    until: z
        .enum(["first-fire"])
        .optional()
        .describe("Switch it off the first time it fires, for a watch waiting on one thing. Absent means it keeps firing."),
    expiresAt: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("When it gives up, in milliseconds. Switched off then, and whoever it was for is told it never fired."),
    target: AutomationTargetSchema.optional().describe(
        "What a passing check sets off: a new agent (the default), an existing conversation, or only a notification to the owner.",
    ),
    // One line a notification and a woken conversation read; an automation has no title of its own.
    note: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("One line on what it watches for, like 'Bun 1.4.3 is published'. Shown in its notifications."),
    prompt: z.string().min(1).describe("What the woken agent is told."),
    // The Visitor chat widget's settings, `webchat` listener automations only, ignored on every other trigger.
    webchat: WebchatConfigSchema.optional().describe("Settings for the public chat widget, for an automation that answers visitors."),
    // Bug intake settings, `issues` triggers only; its own field rather than a shared bag, since a chat's and an
    // intake's fields mostly don't overlap.
    issues: IssuesConfigSchema.optional().describe(
        "Settings for the bug reporter, for an automation that takes crash reports from your own sites and apps.",
    ),
    // Narrows this job's toolbox further than its role allows; the composer enforces that it can only remove, never
    // restore, a shelf the role switched off.
    allowedTools: z
        .array(z.string().min(1))
        .optional()
        .describe(
            "Narrow the woken turn to these tools. For one driven by an outside message this list is the real boundary, because prompt wording is only advice and an empty toolbox is not.",
        ),
    // (2026-12-20) An automation that starts a new agent is a job on Sandbox ▸ Agent ▸ Jobs (`automationJob`), placed on a
    // rung of the model ladder like the sandbox's own jobs, so the models it spends are named once there and shared with
    // every job on the rung, fallbacks and all. Where it is placed lives with the Jobs page's placements (`roleSetups`),
    // not in this file: a save naming `setup` moves it there (automation-save.ts), and the list answers where it is now.
    setup: z
        .string()
        .min(1)
        .max(40)
        .optional()
        .describe(
            "Which rung of the model ladder its new agents run on: `low`, `medium`, `high`, or a rung the owner made on Sandbox ▸ Agent ▸ Jobs. Its models are tried in order there, so a spent account does not stop the job, and editing the rung changes every job on it. Kept with that page's placements, not in this file: a save naming one puts the automation's job there, one naming none leaves it where it is, and a new automation saved with none goes on `medium`. The list answers the rung it is on now, absent while it is on none. Not used to continue a conversation, which runs on its own model, or to only notify.",
        ),
    // Until 2026-12-20 an automation named its own ordered list of models. A list sent now is moved onto a rung at save
    // (one already holding exactly these models, or a new one named after the automation), and one stored before was
    // moved at the sandbox's first start on this version (automations-store.ts automationModelsOntoRungsStep). A record
    // still holding one, where the ladder had no room for another rung, runs on it as before.
    models: z
        .array(ModelPinSchema)
        .min(1)
        .max(10)
        .optional()
        .describe(
            "Superseded by `setup`. A list of models sent with a save is moved onto a rung of the model ladder: the rung already holding exactly these models, or a new one named after the automation, and the automation runs there.",
        ),
    // Read only beside a list of its own (`models`), where it pins every entry of one provider to this account. On a rung
    // an entry names its own account (ModelPinSchema `account`).
    account: z
        .string()
        .optional()
        .describe("Superseded by the rung's own entries, each of which may name the account that pays for it. Sent beside `models` naming one provider, it is kept on that rung's entries."),
    // Absent means the wake reaches no logged-in account at all, the strictest default here, since nobody is at the
    // composer when it fires. Posture only: what the wake may reach is `runAs`'s.
    actsAs: entryId.optional().describe("Which role it speaks as. An unwatched turn naming none reaches no signed-in account at all."),
    // Who its wakes act for (schemas/services.ts): that service's steward, held to the service's access profile. Absent
    // keeps what a wake always did: it acts for the sandbox's owner with no profile, its role the only narrowing.
    runAs: entryId
        .optional()
        .describe(
            "Which service it acts as: whose authority its wakes use, held to that service's access profile. Absent means the sandbox's owner, limited only by its role.",
        ),
    // Listener triggers on a source that identifies senders only (TriggerSource.sender); refused elsewhere at upsert.
    // Absent means everyone the filters admit, wearing `actsAs`.
    senders: SendersSchema.optional().describe(
        "Who may talk to it, and as whom: rules by sender id or group, each naming the role those people get, plus what everyone else gets. Absent admits everyone the trigger's filters do.",
    ),
    // (2026-12-01) Handed to every turn it fires (AgentTurn.safeguardFallback): off by default, so a flagged wake holds
    // for a person like any turn; set, nobody being there to answer, it goes on once on the next older model instead.
    safeguardFallback: z
        .boolean()
        .optional()
        .describe(
            "When the provider's safety classifier stops one of its turns, send that turn again once on the next older model of the same family instead of holding it for a person. Off by default: a flagged turn waits until someone chooses.",
        ),
    // (2026-12-28) Opens each conversation it starts kept separate (`postures.autoLand` false), so on a sandbox that lands
    // finished work by itself this automation's still waits for a person. Absent, its work goes in as any agent's does.
    // Read only for a new agent: a conversation it continues has an answer of its own.
    keepSeparate: z
        .boolean()
        .optional()
        .describe(
            "Keep what its new agents change out of the workspace until a person accepts it on the conversation's card, even where finished work lands by itself. Absent means it lands as any agent's work does. Not used to continue a conversation, which has its own setting, or to only notify.",
        ),
    // Held in the approvals queue rather than run; only a person releases it.
    requireApproval: z.boolean().optional().describe("Hold every fire for a person instead of running it. Only a person can release one of those."),
    // Held visibly in the approvals queue and run by the daemon itself once the hold elapses with no live turn;
    // `requireApproval`, if also set, always wins.
    holdForSeconds: z.number().optional().describe("Hold each fire this long before running it anyway, which is a delay rather than a decision."),
    // Pure classification: the trigger alone can't tell a code chore from an ordinary schedule, so this is stored
    // rather than derived.
    chore: z
        .boolean()
        .optional()
        .describe("This automation is a maintenance job, which is what files it under chores rather than among ordinary automations."),
    // Pure filing, like `chore`: the daemon never reads it. Absent, the panel files it by its role instead, so a set
    // of jobs one role runs reads as one shelf without anybody naming it.
    group: z
        .string()
        .min(1)
        .max(40)
        .optional()
        .describe(
            "Which shelf of the Automations panel it is filed on, like 'Marketing' or 'Releases'. Automations naming the same group are listed together. Absent files it under its role, or with the code chores.",
        ),
    enabled: z.boolean().describe("Whether it fires at all."),
    // (2026-12-04) The sandbox's own switch-off for failing (fire/run-fire.ts quarantineIfSpinning), ended by any switch back
    // on (automations-store.ts switchedTo): it tells a job the sandbox stopped, which still wants somebody, from one switched
    // off by hand. Runs alone cannot: a hand switch-off after a failure, or a lowered limit, reads the same.
    quarantined: z
        .object({ at: z.number().describe("When the sandbox switched it off, in milliseconds."), failures: z.number().int().positive().describe("How many runs in a row had failed.") })
        .optional()
        .describe("Set by the sandbox when it switched this automation off itself after that many failed runs in a row; absent on one switched off by hand. Cleared when it is switched back on. A value sent with a save is ignored."),
    // Stamped by the sandbox on its first save (automation-save.ts), whatever a request sends: who its notices are for.
    createdBy: z
        .string()
        .optional()
        .describe(
            "Who made it, as the sandbox recorded it: a member's email, agent:<conversation id> for one an agent proposed and a person approved, or extension:<publisher.name> for one an extension saved with its own token. Its notices (a watch firing or ending, a one-time wake done) go to them. Set by the sandbox; a value sent with a save is ignored. Absent on one made before it was kept, whose notices go to the sandbox's owner and maintainers.",
        ),
});
export type Automation = z.infer<typeof AutomationSchema>;

/** Whether its fires start a new agent (the default target), the one kind that spends models of its own. */
export const startsAgent = (automation: Pick<Automation, "target">): boolean => (automation.target?.kind ?? "agent") === "agent";

type Listening = Pick<Automation, "enabled" | "expiresAt" | "trigger">;
const armed = ({ enabled, expiresAt }: Listening, now: number): boolean => enabled && (expiresAt === undefined || expiresAt > now);

/** Whether it keeps a sandbox on somebody's own computer awake: switched on, not expired, and set off by a sender outside
 *  that may not try twice (a webhook, a message), so there has to be something up to hear it. One whose messages its owner
 *  lets wait (`maxDelayMinutes`) does not: the sandbox wakes to look for them instead. */
export const keepsAwake = (automation: Listening, now: number): boolean =>
    armed(automation, now) &&
    (automation.trigger.kind === "event" || (automation.trigger.kind === "listener" && automation.trigger.maxDelayMinutes === undefined));

/** The source it looks at every so often instead of listening all the time, and how often; undefined for any other. */
export const looksEvery = (automation: Listening, now: number): { readonly provider: string; readonly minutes: number } | undefined =>
    armed(automation, now) && automation.trigger.kind === "listener" && automation.trigger.maxDelayMinutes !== undefined
        ? { provider: automation.trigger.provider, minutes: automation.trigger.maxDelayMinutes }
        : undefined;

// (2026-12-20) THE JOB AN AUTOMATION'S NEW AGENTS RUN AS on Sandbox ▸ Agent ▸ Jobs, the id its rung is stored under
// (`roleSetups`) and its turns name (`AgentTurn.job`). How an id becomes a job's is models/job-ids.ts.
export const AUTOMATION_JOB_PREFIX = "automation-";
// Where an automation's job goes when nobody named a rung for it: what most automations need, as an extension's job is.
export const AUTOMATION_JOB_SETUP = "medium";
export const automationJob = (id: string): string => jobIdFor(AUTOMATION_JOB_PREFIX, id);

// A wake held for owner approval (automation-holds/<id>.json on the history volume); snapshots the trigger payload so an approved
// run replays exactly what fired, even across a daemon restart.
export const AutomationApprovalSchema = z.object({
    id: entryId.describe("This waiting item's own id, which approving and rejecting take."),
    automationId: z.string().describe("Which automation it came from."),
    // The event/listener payload the wake would have carried; absent for schedule triggers.
    payload: z
        .string()
        .optional()
        .describe(
            "What set it off, kept whole so an approved wake carries the same thing it would have had. Absent for one on a schedule, which carries nothing.",
        ),
    // Snapshotted alongside the payload so an approved wake surfaces on the fleet exactly as an automatic one would.
    origin: AgentOriginSchema.optional().describe(
        "Where the message came from, kept alongside the payload so an approved wake appears on the board exactly as an automatic one would have.",
    ),
    title: z.string().optional().describe("What the conversation would be called."),
    // What the automation's check saw when it passed, so the approved wake carries it as an automatic one would have.
    observed: z.string().optional().describe("What the automation's check saw when it passed, kept so the approved wake is told the same thing."),
    // The thread this wake belongs to, so approving continues it rather than minting a fresh conversation per approval.
    conversationId: z
        .string()
        .optional()
        .describe(
            "The thread this belongs to, when it has one, so approving continues that conversation rather than opening a new one. Without it, one visitor's chat becomes a card per approved message and an agent that meets them again every turn.",
        ),
    sessionId: z.string().optional().describe("The provider session that thread last ran on."),
    // The thread-sessions key the message arrived on, so the approved run settles the same thread; not derivable from
    // `origin`, since a thread is also keyed by the role the sender's lane resolved to.
    thread: z.string().optional().describe("Which inbound thread this belongs to, so the approved run continues that thread's memory rather than a fresh one."),
    // The role the fire resolved to (a sender rule's, or the automation's), snapshotted at hold time and worn by the
    // approved run; also what a project-scoped board files the wake under.
    actsAs: entryId.optional().describe("Which role the approved run speaks as, decided when it was held."),
    // The service the fire resolved to (a sender rule's, or the automation's), snapshotted beside the role.
    runAs: entryId.optional().describe("Which service the approved run acts as, decided when it was held."),
    // (2026-12-24) The inputs from outside it stands for (schemas/blocks.ts), asked about again when it is released: a
    // sender blocked while it waited starts nothing.
    inputs: z.array(z.string()).optional().describe("The recorded inputs it stands for, so one whose sender was blocked while it waited does not run."),
    createdAt: z.number().describe("When it started waiting, in milliseconds."),
    // When the daemon may run this itself, for a `holdForSeconds` hold; absent for a `requireApproval` hold, which only
    // the owner releases.
    autoRunAt: z
        .number()
        .optional()
        .describe(
            "When it goes ahead on its own, in milliseconds, for a hold that is only a delay. Absent for one that genuinely waits on a person, and for one the sandbox did not itself queue, which only a person releases.",
        ),
});
export type AutomationApproval = z.infer<typeof AutomationApprovalSchema>;

// Whether a held wake waits on a person. A countdown hold (`autoRunAt`) releases itself, so counting it would ask the
// owner about something already about to happen on its own.
export const awaitsOwner = (wake: Pick<AutomationApproval, "autoRunAt">): boolean => wake.autoRunAt === undefined;
export const AutomationApprovalsListSchema = z.object({
    approvals: z.array(AutomationApprovalSchema).describe("Everything waiting for a yes."),
    // Reported, never dropped: a file in the queue the sandbox cannot read would otherwise be a hold that never runs and never says why.
    unreadable: z
        .array(z.string())
        .default([])
        .describe("Files in the queue this sandbox could not read, by name. Each is a held wake that cannot be released until it is fixed or removed."),
});
export const AutomationApprovalIdParamSchema = z.object({ id: z.string().describe("Which waiting item.") });
export const AutomationRunSchema = z.object({
    at: z.number(),
    // skipped: the guard said no
    // error: the guard passed but the turn errored
    // interrupted: the daemon died mid-wake; without this value an interrupted fire vanishes from history and reads as
    // never having fired
    // carried: the turn was refused for a spent allowance and the sandbox carried it on by itself, moved to the next
    // model or booked to go again at the reset (its detail says which). Not a failure: 2026-11-25, these were recorded as
    // `error`, painted red and counted toward switching the automation off, against automationFailureLimit's own word
    outcome: z.enum(["completed", "skipped", "error", "interrupted", "carried"]),
    // Why it ended as it did, in the sandbox's words: what the check answered, what failed, whom a notification reached.
    detail: z.string().optional(),
    // (2026-12-29) What it came to, in its own agent's words: the opening of the last message it closed on, as plain text
    // (automations/run-words.ts). Absent for a run that started no agent, and for one whose agent said nothing.
    said: z.string().optional(),
    // Absent only for a run skipped before a conversation was needed.
    conversationId: z.string().optional(),
});
export type AutomationRun = z.infer<typeof AutomationRunSchema>;
// The list row: the stored automation plus its recent runs and next scheduled fire (absent when disabled). Default
// daily ceiling for an event trigger naming none: generous for a busy monitor, small enough that a leak is a bad day,
// not a bad month.
export const FIRE_DAILY_MAX_DEFAULT = 200;
export const AutomationSummarySchema = AutomationSchema.extend({
    revision: RevisionSchema.optional().describe("The revision it is stored at, runs and checks aside, which a save made from this copy names."),
    runs: z.array(AutomationRunSchema),
    nextRun: z.number().optional(),
    // Absent for an automation with no check, and for one never checked.
    watch: WatchStateSchema.optional().describe("What its check saw last and when, for an automation that checks something before it fires."),
    // Door credentials, attached for a maintainer or owner only, never a viewer or a control-token program; kept in the
    // secrets store, not the manifest.
    webhookToken: z
        .string()
        .optional()
        .describe("What a caller presents at /automations/{id}/fire, for an event automation. Shown to a maintainer or the owner only."),
    ingestKey: z
        .string()
        .optional()
        .describe("What a client with no website origin presents to a bug intake. Shown to a maintainer or the owner only."),
});
export type AutomationSummary = z.infer<typeof AutomationSummarySchema>;
export const AutomationsListSchema = z.object({ automations: z.array(AutomationSummarySchema) });
// One person a listener source has heard from (.intentic/records/senders.json), kept per provider so the form can offer
// "seen recently" by name and store the id. Recorded whether or not a rule admitted them: who tried is the point.
export const SenderSeenSchema = z.object({
    id: z.string().describe("The sender id the service vouches for, what a rule stores."),
    name: z.string().describe("What they were called on their last message, for display only."),
    groups: z.array(z.string()).optional().describe("The group ids the service reported on their last message, a Discord role list."),
    firstSeenAt: z.number().describe("When they first reached an automation here, in milliseconds."),
    lastSeenAt: z.number().describe("When they last did, in milliseconds."),
    messages: z.number().describe("How many of their messages reached an automation's filters, admitted or not."),
});
export type SenderSeen = z.infer<typeof SenderSeenSchema>;
export const SendersRosterSchema = z.object({ senders: z.array(SenderSeenSchema).describe("Newest first.") });
export const SendersProviderParamSchema = z.object({ provider: z.string().min(1).describe("Which listener source.") });
export const AutomationIdParamSchema = z.object({ id: z.string() });
export const AutomationEnabledInputSchema = z.object({ id: z.string(), enabled: z.boolean() });
// The automation catalogue: everything that can wake an agent, and what to start from. The daemon merges what it emits
// with what every installed extension declares, so an area gains a trigger by declaring it rather than editing this
// surface. `webchat`/`ci` are the daemon's own sources; a template sits beside the source whose payload it describes,
// or beside its capability's pack if it fires on the generic `event` webhook.

// Absent means the editor offers no such filter, rather than inventing one meaningless to the provider.
const TriggerFieldSchema = z.object({ label: z.string().min(1), placeholder: z.string().min(1), hint: z.string().min(1).optional() });
export const TriggerSourceSchema = z.object({
    // The slug a listener trigger fires on (Trigger.provider).
    provider: z.string().min(1),
    label: z.string().min(1),
    // Simple-icons slug, or an app glyph, the same logo/icon split a capability card and an extension mark draw.
    logo: z.string().min(1).optional(),
    icon: z.string().min(1).optional(),
    // `catchesUp`: one that came while nothing listened is still heard later, so its trigger may take `maxDelayMinutes`.
    events: z.array(z.object({ value: z.string().min(1), label: z.string().min(1), catchesUp: z.literal(true).optional() })),
    channel: TriggerFieldSchema,
    // A SECOND narrowing axis, for sources whose events carry one, `ci` narrows by git ref as well as by repo.
    branchField: TriggerFieldSchema.optional(),
    // How this source names a sender (`author.id`) and, where its messages carry them, a sender's groups; absent means
    // the source vouches for nobody's identity, so the editor offers no sender rules and upsert refuses them.
    sender: TriggerFieldSchema.optional(),
    senderGroup: TriggerFieldSchema.optional(),
    // Only sources whose `message` events distinguish addressed messages set this; absent ⇒ no mention-only filter.
    mentionLabel: z.string().min(1).optional(),
    // The provider owns the payload vocabulary, so it owns the first prompt that explains that payload.
    starterPrompt: z.string().min(1).optional(),
    // (2026-11-26) Set on a source anyone on the internet reaches (a listener's `strangers`), naming which of the owner's
    // admission floors its wakes answer to: `visitor` (a website visitor's), `report` (a bug report's), and (2026-11-27)
    // `contact` (a contact request from a sandbox that is not a contact yet). Absent: a source whose senders the owner
    // connected, held to the team chat floor.
    strangers: z.enum(["visitor", "report", "contact"]).optional(),
    // Its events are facts the sandbox or a paired device states, with nobody waiting for an answer (a pipeline, a phone's
    // signals). Such a source may wake an existing conversation or a person's assistant; one with a person behind it only
    // starts an agent, whose reply goes back to whoever wrote.
    unanswered: z.literal(true).optional(),
    // Any one connected capability is enough; computed client-side, since capability facts are pushed live and a served
    // boolean would go stale between polls.
    requires: z.array(z.string().min(1)).default([]),
    // Whether the declaring extension is on; disabled ones stay listed so a stored automation using it stays readable
    // and editable.
    enabled: z.boolean(),
});
export type TriggerSource = z.infer<typeof TriggerSourceSchema>;

/** Whether everything a trigger on this source admits can wait to be heard: its one event type, or with none named, all. */
export const mayWait = ({ events }: Pick<TriggerSource, "events">, eventType: string | undefined): boolean => {
    const admitted = events.filter((event) => eventType === undefined || event.value === eventType);
    return admitted.length > 0 && admitted.every((event) => event.catchesUp === true);
};
// Absent means it lives in the create dialog's gallery. The two named forms are for what a user wouldn't think to look
// for:
// create: a shelf card that makes the automation in one click, switched off, ready to read (every chore is this)
// configure: a shelf card that opens the dialog prefilled, for a template that can't work unconfigured
export const TemplateOfferSchema = z.enum(["create", "configure"]);
export const AutomationTemplateSchema = z.object({
    // Prefills the automation name, so it is also what "does one of these already exist" is asked by.
    id: z.string().min(1),
    title: z.string().min(1),
    logo: z.string().min(1).optional(),
    icon: z.string().min(1).optional(),
    // Same rule as a source's: any one connected is enough, empty ⇒ always offered.
    requires: z.array(z.string().min(1)).default([]),
    trigger: TriggerSchema,
    // Prefills the guard command (a shell one-liner; non-zero exit skips the wake).
    guard: z.string().min(1).optional(),
    // Prefill a watch: a ready-made check, when it fires, whether it retires, and what it sets off.
    source: WatchSourceSchema.optional(),
    fireOn: FireOnSchema.optional(),
    until: z.enum(["first-fire"]).optional(),
    target: AutomationTargetSchema.optional(),
    // Prefills the countdown hold: each fire waits this long, visibly and cancellably, before starting itself.
    holdForSeconds: z.number().int().positive().optional(),
    prompt: z.string().min(1),
    // The card's disclosure under the title, "instant", "checks every 5 min", "skips changes under 20 lines".
    note: z.string().min(1).optional(),
    // Post-save instructions: where to paste the webhook URL this automation just minted.
    setup: z.string().min(1).optional(),
    // What the shelf card says under the title. Only offered templates need one; a gallery entry has its
    // trigger beside it for context.
    description: z.string().min(1).optional(),
    offer: TemplateOfferSchema.optional(),
    // Whether the created automation watches this codebase, carried since the trigger alone can't distinguish a chore
    // from an ordinary schedule.
    chore: z.boolean().optional(),
});
export type AutomationTemplate = z.infer<typeof AutomationTemplateSchema>;
export const AutomationCatalogSchema = z.object({
    sources: z.array(TriggerSourceSchema),
    templates: z.array(AutomationTemplateSchema),
    // (2026-11-26) Each installed extension's watch kinds; absent from an older daemon (BUILT_IN_WATCH_KINDS).
    watchKinds: z.array(WatchKindSchema).optional(),
});
export type AutomationCatalog = z.infer<typeof AutomationCatalogSchema>;
