import { turnReader } from "../../auth/scope/turn-reader.js";
import type { Context } from "hono";
import { AgentHarnessSchema, type AgentProvider, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { listSubagentSessions, type SubagentWaitUntil } from "./subagents.js";
import { type ChildLookups, waitForWork, workWaitAnswer } from "./waiting/work-wait.js";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { childLandingWords } from "../../conversations/land/child-lands.js";
import { type ChildActionResult, type ChildSupervisor, childReportOf, handOffRefusal, pendingQuestionOf, supervisorFor } from "./children.js";
import { childResultOf } from "./child-records.js";
import { receiptedSupervisor } from "./retries/call-receipts.js";
import { HALF_A_MOVE } from "./child-words.js";
import { spawnCatalogText, spawnableProviders } from "./spawn-catalog.js";
import { markSpentByHand, unmarkSpentByHand } from "../../usage/spent-by-hand.js";
import { opt } from "../../opt.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";
import { worktreeOf } from "../../conversations/registry/agents-store.js";
import { parseJsonOr } from "@intentic/base/json";

// The `agents` CLI's shell door onto the child-agent service, using the same engine as the in-process tool calls.
// Scoped to the agent token; the real gate is the arming planTurn already recorded (children.ts armSupervisor), not the
// token. Conversation comes from `x-intentic-conversation`, believed only with its turn's proof (seams/workload-stamp.ts):
// every turn presents the same agent token, so a bare name once let one conversation spawn, steer and cancel as another.
// (2026-11-24) A shell naming none is no longer read as the sole live turn: an agent that unset its stamp makes the same
// call, and could have been read as another conversation's turn once its own had ended.

const conversationOf = (c: Context<AppEnv>): string | undefined => {
    const claim = turnClaimOf((name) => c.req.header(name));
    return claim.kind === "proven" ? claim.conversationId : undefined;
};

// A name without its proof is refused before any handler reads it, in one place for every route of the door.
const provenOrNone =
    (route: (c: Context<AppEnv>) => Promise<Response>) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const claim = turnClaimOf((name) => c.req.header(name));
        return claim.kind === "unproven" ? c.json({ ok: false, message: `Refused: ${unprovenTurnWords(claim.named)}.` }, 403) : await route(c);
    };

const SpawnBodySchema = z.object({
    prompt: z.string().min(1),
    description: z.string().max(200).optional(),
    // Both required: a child may not be pointed nowhere.
    provider: z.string().min(1),
    model: z.string().min(1),
    harness: AgentHarnessSchema.optional(),
    effort: z.string().min(1).optional(),
    // Which machine runs it: a runner's name, or "here" for this sandbox; absent lets the fleet place it where there is
    // room (runners/child-placement.ts), the answer to prefer.
    on: z.string().min(1).optional(),
    // Other children of this conversation it starts after, once their work is in its checkout (child-after.ts).
    after: z.array(z.string().min(1)).max(16).optional(),
    // The failed child of this conversation this spawn retries, which links it into that child's chain (retry-chains.ts).
    retryOf: z.string().min(1).optional(),
});

// Wait's default and ceiling: long enough for a real child, short enough that a forgotten wait still returns.
const WAIT_DEFAULT_S = 600;
const WAIT_MAX_S = 1800;

const CancelBodySchema = z.object({ child: z.string().min(1) });

// A task for another sandbox (`contacts task`): the contact, older sandbox or sandbox the person is in that `to` names, the
// whole task, and its one-line name.
const DelegateBodySchema = z.object({
    to: z.string().min(1),
    // As the person this conversation acts for: their own contact there first, else their route (`contacts task
    // --as-me`, links/linked-destinations.ts).
    via: z.literal("person").optional(),
    task: z.string().min(1),
    description: z.string().max(200).optional(),
});

const SendBodySchema = z.object({
    child: z.string().min(1),
    message: z.string().min(1),
    // Moves a finished, failed or paused child to this provider and model for this turn (children.ts sendToChild).
    provider: AgentProviderSchema.optional(),
    model: z.string().min(1).optional(),
});

// The move a send body names, where it names both halves of one.
const rehomeOfBody = (body: z.infer<typeof SendBodySchema>): { readonly provider: AgentProvider; readonly model: string } | undefined =>
    body.provider === undefined || body.model === undefined ? undefined : { provider: body.provider, model: body.model };

// What a send body gets from the supervisor. Half a move goes nowhere rather than out unmoved, which would read as moved.
const sendOf = async (
    supervisor: ChildSupervisor,
    body: z.infer<typeof SendBodySchema>,
): Promise<{ readonly result: ChildActionResult; readonly status: 200 | 400 | 409 }> => {
    if ((body.provider === undefined) !== (body.model === undefined)) {
        return { result: HALF_A_MOVE, status: 400 };
    }
    const result = await supervisor.send(body.child, body.message, rehomeOfBody(body));
    return { result, status: result.ok ? 200 : 409 };
};

// One of `answers` (keyed by question text) or `text` (a one-question card's shorthand).
const AnswerBodySchema = z
    .object({
        child: z.string().min(1),
        answers: z.record(z.string(), z.array(z.string())).optional(),
        text: z.string().min(1).optional(),
    })
    .refine((body) => body.answers !== undefined || body.text !== undefined, { message: "answers or text required" });

const WaitBodySchema = z.object({
    target: z.string().min(1).optional(),
    until: z.array(z.enum(["blocked", "finished"])).min(1).optional(),
    timeoutSeconds: z.number().min(5).max(WAIT_MAX_S).optional(),
});

// Marking a model spent by hand, the last resort for a plan that reports nothing. `spent: false` unmarks.
const SpentBodySchema = z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
    // Absent marks every connected account of the provider, which is what a spent subscription usually means.
    account: z.string().min(1).optional(),
    spent: z.boolean().default(true),
    // Kept on the entry so whoever reads the mark later knows what it was about.
    why: z.string().max(200).optional(),
});

// A wait's arguments: an empty body is a wait on everything with the defaults, a malformed one is no arguments at all,
// never those defaults, or a wait meant for one child would return on any other.
const waitBody = (text: string): unknown => {
    if (text.trim() === "") {
        return {};
    }
    return parseJsonOr(text, undefined);
};

// What a wait through the CLI reads of a child beyond its roster row, a linked one's from its follower.
const childLookupsOf = (services: Services): ChildLookups => ({
    pendingQuestion: (childId) =>
        services.linkedChildren.owns(childId) ? services.linkedChildren.pendingQuestion(childId) : pendingQuestionOf(services.conversations, childId),
    report: (childId) => (services.linkedChildren.owns(childId) ? services.linkedChildren.report(childId) : childReportOf(services.conversations, childId)),
    landing: (childId) => (services.linkedChildren.owns(childId) ? services.linkedChildren.landing(childId) : childLandingWords(services.agents, childId)),
    result: (childId) => (services.linkedChildren.owns(childId) ? undefined : childResultOf(services.conversations, childId)),
    machine: (childId) => (services.linkedChildren.owns(childId) ? undefined : worktreeOf(services.agents.entry(childId))?.runner),
});

// The two doors on a child's work held off this conversation's checkout (child-held.ts): `merge` brings it in with
// conflict markers, `settle` records that the parent already brought it in some other way.
const heldWorkRoute =
    (services: Services, door: "merge" | "settle") =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        const supervisor = supervisorFor(services.conversations, conversationId);
        if (supervisor === undefined) {
            return c.json({ ok: false, message: "This conversation may not supervise agents: no turn with full agency has run on it." }, 403);
        }
        // allow(silent-catch): a body that is not JSON is answered as a malformed one, just below.
        const parsed = CancelBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: 'Pass JSON like {"child": "sub-…"}.' }, 400);
        }
        const result = await supervisor[door](parsed.data.child);
        return c.json(result, result.ok ? 200 : 409);
    };

/* A shell's `Idempotency-Key` names one spawn, send or cancel across its retries: a retry under the same key is answered
   with what the first call did (call-receipts.ts), and the same key asking something else is refused. Absent, each call
   acts as before. */
const IDEMPOTENCY_HEADER = "idempotency-key";

// The conversation's supervisor, its moves answered once per key where the request names one.
const keyedSupervisor = (services: Services, c: Context<AppEnv>, conversationId: string): ChildSupervisor | undefined => {
    const supervisor = supervisorFor(services.conversations, conversationId);
    if (supervisor === undefined) {
        return undefined;
    }
    const deps = { conversations: services.conversations, historyRoot: services.config.historyRoot, logger: services.logger };
    return receiptedSupervisor(deps, conversationId, c.req.header(IDEMPOTENCY_HEADER), supervisor);
};

const createChildrenRoutes = (services: Services) => ({
    /** POST /children/spawn — start a child; answers `{ok:true,id}` the moment it is queued, before any wait for memory. */
    spawn: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation to file the child under: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        const supervisor = keyedSupervisor(services, c, conversationId);
        if (supervisor === undefined) {
            return c.json(
                { ok: false, message: "This conversation may not spawn agents: no turn with full agency has run on it (or the daemon restarted since)." },
                403,
            );
        }
        const parsed = SpawnBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            // The refusal includes the live catalogue, so a model isn't left guessing what's actually connected.
            const catalog = spawnCatalogText(await spawnableProviders(services));
            return c.json(
                {
                    ok: false,
                    message: `A spawn needs a prompt, a provider and a model: pass JSON like {"prompt": "...", "provider": "...", "model": "..."}.\n\nConnected right now:\n${catalog}`,
                },
                400,
            );
        }
        // The prompt, provider and model it must name, then each knob only where one was named.
        const { description, harness, effort, on, after, retryOf, ...named } = parsed.data;
        const knobs = { ...opt("description", description), ...opt("harness", harness), ...opt("effort", effort), ...opt("on", on) };
        const result = await supervisor.spawn({ ...named, ...knobs, ...opt("after", after), ...opt("retryOf", retryOf) });
        return c.json(result, result.ok ? 200 : 409);
    },
    /** GET /children/providers — what a child could be started on right now, and what still has allowance. */
    providers: async (c: Context<AppEnv>): Promise<Response> => {
        const providers = await spawnableProviders(services);
        // `?all=1` names every unmetered model instead of counting the tail of them.
        const all = c.req.query("all");
        const named = all !== undefined && all !== "" && all !== "0" && all !== "false";
        // Both shapes: the CLI and the MCP tool print the text, anything reading this as data gets the rows.
        return c.json({ providers, text: spawnCatalogText(providers, Date.now(), { all: named }) });
    },
    /**
     * POST /children/providers/spent — marks one provider's model out of allowance by hand (the last resort for a plan
     * that publishes nothing to read: Cursor, Devin), believed 24h; or unmarks it, which also takes back a provider's
     * own refusal where nothing else can (spent-by-hand.ts unmarkSpentByHand).
     */
    markSpent: async (c: Context<AppEnv>): Promise<Response> => {
        // allow(silent-catch): a body that is not JSON is answered by the refusal below, which says what to send; the
        // parse error itself adds nothing a caller could act on.
        const parsed = SpentBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json(
                {
                    ok: false,
                    message: `Marking a model spent needs a provider and a model: pass JSON like {"provider": "cursor", "model": "claude-opus-5-5"}, or {"spent": false} to unmark.`,
                },
                400,
            );
        }
        const { provider, model, account, spent, why } = parsed.data;
        const asked = { provider, model, ...opt("account", account) };
        const outcome = spent ? await markSpentByHand(services, { ...asked, ...opt("why", why) }) : await unmarkSpentByHand(services, asked);
        return c.json(outcome, outcome.ok ? 200 : 400);
    },
    /** POST /children/wait — long-poll on this conversation's children and background commands. */
    wait: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ outcome: "unknown-target", note: "No conversation: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." });
        }
        const parsed = WaitBodySchema.safeParse(waitBody(await c.req.text()));
        if (!parsed.success) {
            return c.json({ outcome: "unknown-target", note: "The wait's own arguments did not parse." }, 400);
        }
        const until: readonly SubagentWaitUntil[] = parsed.data.until ?? ["blocked", "finished"];
        const result = await waitForWork(services.conversations, conversationId, {
            ...(parsed.data.target !== undefined ? { target: parsed.data.target } : {}),
            until,
            timeoutMs: Math.round((parsed.data.timeoutSeconds ?? WAIT_DEFAULT_S) * 1000),
            signal: c.req.raw.signal,
        });
        return c.json(
            workWaitAnswer(result, childLookupsOf(services)),
        );
    },
    /** POST /children/send — steer a working child, or run a follow-up turn on a settled one. */
    send: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        const supervisor = keyedSupervisor(services, c, conversationId);
        if (supervisor === undefined) {
            return c.json({ ok: false, message: "This conversation may not supervise agents: no turn with full agency has run on it." }, 403);
        }
        const parsed = SendBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: 'Pass JSON like {"child": "sub-…", "message": "…"}.' }, 400);
        }
        const { result, status } = await sendOf(supervisor, parsed.data);
        return c.json(result, status);
    },
    /** POST /children/cancel — stop a child's running turn, its pending start, or the re-run the sandbox booked for it. */
    cancel: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        const supervisor = keyedSupervisor(services, c, conversationId);
        if (supervisor === undefined) {
            return c.json({ ok: false, message: "This conversation may not supervise agents: no turn with full agency has run on it." }, 403);
        }
        // allow(silent-catch): a body that is not JSON is answered as a malformed one, just below.
        const parsed = CancelBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: 'Pass JSON like {"child": "sub-…"}.' }, 400);
        }
        const result = await supervisor.cancel(parsed.data.child);
        return c.json(result, result.ok ? 200 : 409);
    },
    /** POST /children/merge — bring a child's work held off this conversation's checkout into it, with conflict markers. */
    merge: heldWorkRoute(services, "merge"),
    /** POST /children/settle — record a held child's work as already brought into this checkout by hand. */
    settle: heldWorkRoute(services, "settle"),
    /** POST /children/answer — settle a child's question; consent cards refuse, they are the owner's. */
    answer: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        const supervisor = supervisorFor(services.conversations, conversationId);
        if (supervisor === undefined) {
            return c.json({ ok: false, message: "This conversation may not supervise agents: no turn with full agency has run on it." }, 403);
        }
        const parsed = AnswerBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: 'Pass JSON like {"child": "sub-…", "answers": {"<question>": ["<pick>"]}} or {"child": "sub-…", "text": "…"}.' }, 400);
        }
        const { child, text } = parsed.data;
        // A bare `text` answer maps onto the question's own key; on a multi-question card the rest are unanswered.
        const answers =
            parsed.data.answers ??
            ((): Record<string, string[]> => {
                const pending = services.linkedChildren.owns(child) ? services.linkedChildren.pendingQuestion(child) : pendingQuestionOf(services.conversations, child);
                const first = pending?.questions?.[0]?.question;
                return { [first ?? ""]: [text ?? ""] };
            })();
        const result = await supervisor.answer(child, answers);
        return c.json(result, result.ok ? 200 : 409);
    },
    /** POST /children/delegate — hand a task to another sandbox: a contact, an older sandbox's link card, or the person's own route. */
    delegate: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: "No conversation to file the task under: this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset)." }, 400);
        }
        // The same gate a link card's `delegate` asks: its turn's arming, and a spawned child's hand-offs staying with the lead.
        const refusal = handOffRefusal(services.conversations, conversationId);
        const supervisor = supervisorFor(services.conversations, conversationId);
        if (refusal !== undefined || supervisor === undefined) {
            return c.json({ ok: false, message: refusal ?? "This conversation may not hand work on." }, 403);
        }
        // allow(silent-catch): a body that is not JSON is answered as a malformed one, just below.
        const parsed = DelegateBodySchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: 'Pass JSON like {"to": "<contact>", "task": "...", "description": "..."}; `contacts` lists them.' }, 400);
        }
        const result = await supervisor.delegate({ to: parsed.data.to, via: parsed.data.via, task: parsed.data.task, description: parsed.data.description });
        // A refusal that raised a card asking a person (their pairing) is a need left open, as `capabilities request` answers one.
        return c.json(result, result.ok ? 200 : result.open === undefined ? 409 : 202);
    },
    /** GET /children/links — the older sandboxes' link cards this conversation's turn may hand work to, and whether each answers. */
    links: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        const supervisor = conversationId === undefined ? undefined : supervisorFor(services.conversations, conversationId);
        if (supervisor === undefined) {
            return c.json({ ok: false, message: "This conversation may not hand work on: no turn with full agency has run on it." }, 403);
        }
        return c.json({ ok: true, links: await supervisor.links() });
    },
    /** GET /children — this conversation's children, every kind, live first. */
    list: async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        // The header is the caller's to write: a member reads only the children of a conversation they may read.
        const reads = await turnReader(services, c);
        const sessions =
            conversationId === undefined || !reads(conversationId)
                ? []
                : listSubagentSessions(services.conversations).filter((session) => session.conversationId === conversationId);
        return c.json({ sessions });
    },
});

// The child-agent surface: start a full agent on any connected provider, park for input, list this conversation's
// children.
// The gate is the arming recorded at plan time, since the agent token names the sandbox, never a role; scoped
// like `services`/`capabilities`.
export const childrenRawRoutes = defineRawRoutes((services: Services) => {
    const childrenRoutes = createChildrenRoutes(services);
    return {
        "POST /children/spawn": provenOrNone(childrenRoutes.spawn),
        // What a child could be started on now, with each model's remaining allowance.
        "GET /children/providers": provenOrNone(childrenRoutes.providers),
        "POST /children/providers/spent": provenOrNone(childrenRoutes.markSpent),
        "POST /children/wait": provenOrNone(childrenRoutes.wait),
        "POST /children/send": provenOrNone(childrenRoutes.send),
        "POST /children/answer": provenOrNone(childrenRoutes.answer),
        "POST /children/cancel": provenOrNone(childrenRoutes.cancel),
        "POST /children/merge": provenOrNone(childrenRoutes.merge),
        "POST /children/settle": provenOrNone(childrenRoutes.settle),
        // A task handed to another of the owner's sandboxes over a link card, and which ones this turn may hand work to.
        "POST /children/delegate": provenOrNone(childrenRoutes.delegate),
        "GET /children/links": provenOrNone(childrenRoutes.links),
        "GET /children": provenOrNone(childrenRoutes.list),
    };
});
