import { z } from "zod";
import { AccountUsageWireSchema } from "./plan-limits.js";
import { SignInCatcherSchema } from "../loopback-catch.js";
import { KeyedProviderSchema } from "./provider-subscriptions.js";
import { ResolvedReasoningSchema } from "../endpoint-reasoning.js";
import { ToolCallsVerdictSchema } from "../../models/harness/harness-profile.js";
// Claude uses PKCE paste-back (start → exchange); Codex uses OpenAI's device-code flow (start → poll). A sandbox can
// hold several accounts per provider; `id` is the store key, `label` the display name. Tokens never ride this shape —
// connection is existence in the list.

export const OauthAccountSchema = z.object({
    id: z.string().describe("The account's id, which is what a turn names to spend on it and what disconnecting takes."),
    label: z.string().describe("What it is called here, which somebody can change."),
    email: z
        .string()
        .optional()
        .describe(
            "Who it signs in as, in the provider's own words. Kept beside the label rather than folded into it, so a renamed account can still say whose it is. Absent when the provider says nothing, which is exactly when renaming is the only answer.",
        ),
    organization: z.string().optional().describe("Which organisation it belongs to, where the provider says."),
    variant: z
        .string()
        .optional()
        .describe(
            "Which of the provider's sign-ins it came from: the estate, for a provider selling more than one (Z.ai's international or mainland plan), or the loop's own door, for a loop that signs in with a program of its own (Grok Build's CLI beside Grok's OpenCode sign-in). With the email and organisation, it is who the account is: a sign-in matching all three lands on this account again, same id.",
        ),
    scope: z.string().optional().describe("What the credential is permitted to do, in the provider's terms."),
    connectedAt: z.number().describe("When it was connected, in milliseconds."),
    connectedBy: z
        .string()
        .optional()
        .describe(
            "Who connected it, by the address they signed in with, where a person on this sandbox did. An account is always its connector's to run on. Absent for one connected before this was recorded, or by the owner's own tools.",
        ),
    needsReauth: z
        .boolean()
        .optional()
        .describe("Its stored credential can no longer be renewed and somebody has to sign in again. Absent means healthy, or not checked yet."),
    detail: z.string().optional().describe("Why, in words a person can act on."),
    freeTier: z.boolean().optional().describe("Whether the provider reported a free plan at sign-in, even when it publishes no usage."),
    models: z.array(z.string()).optional().describe("Which model ids this account offers, when known."),
    seatRefusal: z
        .string()
        .optional()
        .describe(
            "Its organisation has switched it off for this harness (no seat): it still signs in and its plan limits may still read, but no turn can run on it until an admin gives access back. The provider's own sentence; cleared by the next turn that runs on it. Absent means no refusal is on file.",
        ),
    usage: AccountUsageWireSchema.optional().describe(
        "How full its plan limits were when last measured, so a picker can show what is left before committing work to it. Absent until a reading exists, which reads as unknown rather than as nothing left.",
    ),
});
export type OauthAccount = z.infer<typeof OauthAccountSchema>;
export const OauthAccountListSchema = z.object({
    accounts: z
        .array(OauthAccountSchema)
        .describe("The connected accounts. Tokens never travel in this shape: being in this list is what connected means."),
});
export type OauthAccountList = z.infer<typeof OauthAccountListSchema>;
// Read off the query string as `?force=1`.
export const AccountListQuerySchema = z.object({
    force: z
        .stringbool()
        .default(false)
        .describe(
            "Measure the plan limits again before answering, rather than serving a recent reading. Slower, and the right thing when somebody has just changed a plan and is asking whether what they can see is still true.",
        ),
});
// Address one account of a provider (disconnect, and the turn's `account`).
export const AccountIdSchema = z.object({ id: z.string().min(1).describe("Which account.") });
// Only for accounts whose credential the sandbox itself owns.
export const AccountRenameSchema = z.object({
    id: z.string().min(1).describe("Which account."),
    label: z.string().max(80).describe("The new name. Blank restores the one derived from the sign-in, rather than leaving a nameless row."),
});
// One shape for every sign-in, whatever the vendor's mechanism; nothing redeemable rides on it, only the daemon ever
// holds a secret. `flow` says how the attempt ends, which no other field can tell you:
// device: finishes upstream; watch the attempt.
// redirect: needs the landing address brought back.
// paste: needs the code the page showed.
export const LoginFlowSchema = z.enum(["device", "redirect", "paste"]);
export type LoginFlow = z.infer<typeof LoginFlowSchema>;
export const LoginStartSchema = z.object({
    url: z.string().describe("The page to open and sign in on."),
    code: z
        .string()
        .describe("The one-time code the page will ask for, where the vendor issues one. Blank when the page is already addressed to this attempt."),
    state: z
        .string()
        .describe(
            "For a redirect sign-in, the marker in the address the browser lands on, so a pasted URL can be recognised as this attempt's. Blank otherwise.",
        ),
    flow: LoginFlowSchema.describe(
        "How this attempt ends. A device sign-in finishes by itself and you watch the account list; a redirect needs the address it landed on handed back; a paste needs the code the page showed.",
    ),
    variant: z.string().describe("Which of the provider's estates this attempt signs in to. Blank for a provider with one."),
    handshake: z
        .string()
        .describe(
            "This attempt's id, for finishing or abandoning it. Not a credential and not redeemable: the proof that completes the sign-in never leaves the sandbox.",
        ),
    expiresAt: z.number().describe("When this attempt stops being answerable, in milliseconds, so a card can stop waiting instead of spinning."),
    catchers: z
        .array(SignInCatcherSchema)
        .optional()
        .describe(
            "Who is watching for where the browser lands, on the machine it is on: a device or a browser of yours. Listed means the sign-in finishes by itself once the page is approved there; the paste stays open for a browser anywhere else. Empty or absent means nothing is watching.",
        ),
});
export type LoginStart = z.infer<typeof LoginStartSchema>;
// e.g. Z.ai's international vs. mainland plans.
export const LoginRequestSchema = z.object({
    variant: z.string().min(1).optional().describe("Which estate to sign in to. Absent takes the provider's default."),
});
// Only the two flows needing something back (paste's code, redirect's address) supply one; no state field, unlike the
// translator's — this handshake is held right here, so the caller's own state would be checking a claim against itself.
export const LoginCompleteSchema = z.object({
    handshake: z.string().min(1).describe("Which attempt this belongs to."),
    code: z.string().optional().describe("The code the sign-in page showed, for a paste sign-in."),
    redirectUrl: z.string().optional().describe("The address the browser was sent to, whole, for a redirect sign-in. The grant is inside it."),
    label: z.string().optional().describe("What to call the account. Blank derives one from the sign-in."),
});
// Absent when the daemon still has minting to do; the row lands in the account list minutes later.
export const LoginCompletedSchema = z.object({
    account: OauthAccountSchema.optional().describe(
        "The account it connected, where the sign-in ends here. Absent means keep watching the account list.",
    ),
});
// One attempt's standing, for a card to watch the attempt itself rather than the account list: a list that already
// held an account says nothing about whether this sign-in, adding another, has landed.
// Who is still watching for where the browser lands, re-read on every status: a device whose link dropped, or whose
// agent restarted, stops listening, and a card still promising "finishes by itself" would wait on nobody.
const LiveCatchersSchema = z
    .array(SignInCatcherSchema)
    .optional()
    .describe(
        "Who is still watching for where the browser lands, for an attempt that started with somebody watching. Empty means every watcher has gone (a device disconnected, a browser closed): the sign-in will not finish by itself any more, and the address the browser landed on has to be handed back. Absent for an attempt nobody watched.",
    );
// The watchers are let go the moment one of them catches the landing, seconds before the account is on file: without this
// those seconds read as "every watcher has gone", and the card asked for an address the sandbox already held.
const LandedSchema = z
    .boolean()
    .optional()
    .describe(
        "The browser landed where somebody was watching, and what it brought back is being redeemed: nothing is left to hand back, and the attempt ends by itself in a moment. `catchers` is absent then, since nobody has to watch any more.",
    );
export const LoginStatusSchema = z.discriminatedUnion("status", [
    z.object({ status: z.literal("wait"), catchers: LiveCatchersSchema, landed: LandedSchema }),
    z.object({
        status: z.literal("ok"),
        account: OauthAccountSchema.optional().describe("The account it connected. Absent where the row lands in the account list a little later."),
    }),
    z.object({ status: z.literal("error"), error: z.string().min(1).describe("Why it failed, to show as it is.") }),
]);
export type LoginStatus = z.infer<typeof LoginStatusSchema>;
export const LoginStatusQuerySchema = z.object({ handshake: z.string().min(1).describe("Which attempt.") });
// Tidiness, not a security boundary: an unanswered attempt also times out on its own (`expiresAt`).
export const LoginCancelSchema = z.object({ handshake: z.string().min(1).describe("Which attempt to stop waiting on.") });
// codex/grok/kimi/gemini via CLIProxyAPI; `flow` is explicit even when a provider's URL already embeds an optional
// code.
export const TranslatorStartSchema = z.object({
    url: z.string().describe("The page to open."),
    code: z.string().describe("The one-time code, where the provider uses one."),
    state: z.string().min(1).describe("The handshake's id, which status reads and the finishing call sends back."),
    flow: z
        .enum(["device", "redirect"])
        .describe(
            "Which shape this is. A device sign-in finishes by itself and you poll the attempt; a redirect needs the address it landed on handed back. Said outright rather than guessed at from whether a code happens to exist.",
        ),
    catchers: z
        .array(SignInCatcherSchema)
        .optional()
        .describe(
            "Who is watching for where the browser lands, on the machine it is on: a device or a browser of yours. Listed means the sign-in finishes by itself once the page is approved there; the paste stays open for a browser anywhere else. Empty or absent means nothing is watching.",
        ),
});
export const TranslatorStatusSchema = z.discriminatedUnion("status", [
    z.object({ status: z.literal("wait"), catchers: LiveCatchersSchema, landed: LandedSchema }),
    z.object({ status: z.literal("ok") }),
    z.object({ status: z.literal("error"), error: z.string().min(1) }),
]);
export type TranslatorStatus = z.infer<typeof TranslatorStatusSchema>;
// What the provider says of one account's verification when asked now. Only the two first are its word.
export const TranslatorVerificationSchema = z.object({
    verification: z
        .enum(["clear", "wanted", "unanswered"])
        .describe(
            "`clear`: the provider serves this account, nothing is asked of its owner. `wanted`: its owner still has to verify it on the provider's page, which the account list names. `unanswered`: the provider could not be asked, or said neither, so the account stands as it was.",
        ),
});
export type TranslatorVerification = z.infer<typeof TranslatorVerificationSchema>;
// Grant rides in the URL as `?code=&state=`.
export const TranslatorCompleteSchema = z.object({
    provider: KeyedProviderSchema.describe("Which provider."),
    redirectUrl: z.string().min(1).describe("The address the browser was sent to, whole. The grant is inside it."),
    state: z.string().min(1).describe("The handshake this belongs to. A mismatch is refused."),
});
// Resolved daemon-side (live discovery, a persisted fallback, a seed floor), never empty. Every field is
// provider-reported, nothing curated here, so an id-only provider renders label-only rather than a hand-written table.
// Order is meaningful: the provider's own preference order, never re-ranked.
export const ModelBadgeSchema = z.enum(["reasoning", "fast"]);
export type ModelBadge = z.infer<typeof ModelBadgeSchema>;
// Why a model may run one-shot helper jobs (a commit message, a title) and never an agent turn. Only a positive answer
// sets it, so a server that says nothing leaves a model usable:
// no-tool-calls: its server reports a chat template that cannot call tools (llama.cpp's /props `chat_template_caps`),
//   and llama.cpp drops a turn's tools without a word, so the turn would run and do nothing useful
// instant-tier: the curated local model sold as too small to drive a turn (LOCAL_MODELS' `instant` rung)
export const HelperOnlySchema = z.enum(["no-tool-calls", "instant-tier"]);
export type HelperOnly = z.infer<typeof HelperOnlySchema>;
export const ModelSchema = z.object({
    id: z.string().describe("What to name when asking for this model."),
    label: z.string().describe("What to call it on screen."),
    acceptsImages: z.boolean().optional().describe("Whether the model accepts image input, where the server says."),
    efforts: z.array(z.string()).optional().describe("The thinking levels it accepts, where the provider says. Empty means use your own defaults."),
    // Only a positive answer sets it, so a provider that says nothing keeps its switch.
    alwaysThinks: z
        .boolean()
        .optional()
        .describe(
            "Set where the provider says this model cannot be asked to answer without thinking: it thinks whatever a turn says, so no switch for it is offered. Absent means nothing has said so.",
        ),
    description: z
        .string()
        .optional()
        .describe(
            "What it is good for, in the provider's own words. Absent where the provider publishes only ids, which is the honest answer rather than something to paper over with a hand-written table.",
        ),
    badges: z.array(ModelBadgeSchema).optional().describe("What it is known for, where the provider says so."),
    // The served window, not the training length — memory can clamp it lower. Turns are refused against this. Absent
    // means unknown, never unlimited.
    contextWindow: z.number().optional().describe("How many tokens this model will accept in one request, where the server publishes it."),
    // Ollama and LM Studio choose a model's window when they load it and publish nothing before; what they will choose
    // by default is small and known, so it is published as the window, marked as ours rather than theirs. Absent beside
    // a window (a list an older daemon persisted) reads as reported.
    contextWindowSource: z
        .enum(["reported", "assumed"])
        .optional()
        .describe(
            "Where contextWindow came from. reported: the server said this is what it serves. assumed: the model is not loaded yet and its server publishes no window for it, so this is that server's default for a model nobody configured; the real figure is read once the model loads.",
        ),
    contextWindowMax: z
        .number()
        .optional()
        .describe(
            "The most these weights were trained to take, where the server says. It is what a larger window can be raised to, never what a turn is measured against.",
        ),
    servedBy: z
        .enum(["ollama", "lmstudio"])
        .optional()
        .describe("Which program serves this model, where its own API answered. It decides how the model's window is changed. Absent for any other server."),
    helperOnly: HelperOnlySchema.optional().describe(
        "Set where this model may write commit messages, titles and other one-shot jobs but never run a chat turn, and why: its server says it cannot call tools, or it is the small local model kept for quick jobs. Absent means nothing has said it cannot.",
    ),
    // Google's channel names each thinking level of one model as an id of its own (`gemini-4-neon-high`) beside the row
    // that takes every level as an effort (`gemini-4-neon-xhigh`); listing both put the effort in the picker and the
    // composer's meter at once. Mistral lists each model once for every name it goes by.
    foldedInto: z
        .string()
        .optional()
        .describe(
            "Set where this id is another row's model under a second name (`mistral-large-latest`), or one of its thinking levels fixed in a name of its own: the id of that row, which pickers list in its place. This id still runs, for a chat or automation already pinned to it.",
        ),
    // Open strings, never an enum: the vocabulary is the servers' own and grows without this contract (models/endpoints/model-kinds.ts).
    produces: z
        .array(z.string())
        .optional()
        .describe(
            "What it gives back, where its server says: `text`, `decisions`, `image`, `video`, `speech`, `transcription`, `audio`, `embeddings`, `rerank`. Absent means text.",
        ),
    // Stamped by the daemon from the endpoint's Reasoning field when it is read, never stored with the probed catalog.
    reasoning: ResolvedReasoningSchema.optional(),
    // A model that failed runs lean whatever serves it (models/harness/harness-profile.ts); one nothing has tested says nothing.
    toolCalls: ToolCallsVerdictSchema.optional().describe(
        "How this model did on the sandbox's tool-call smoke test: `verified` it called a tool as asked, `failed` it did not. Absent where no test has run.",
    ),
});
export type Model = z.infer<typeof ModelSchema>;
export const ModelsSchema = z.object({
    models: z.array(ModelSchema).describe("What this provider serves, in its own preference order, which is not rearranged here. Never empty."),
    // Beside the list rather than in it: every reader of `models` takes a row for one a chat can run on.
    others: z
        .array(ModelSchema)
        .optional()
        .describe(
            "What else it serves: models that write no text, each saying what it gives back in `produces` (a decision model, one that draws or speaks). None of them can run a chat; a job that takes their kind can use one.",
        ),
    default: z.string().describe("Which one a fresh conversation starts on. Always present."),
});
