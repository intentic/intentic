import { turnReader } from "../../auth/scope/turn-reader.js";
import type { Context } from "hono";
import { z } from "zod";
import { parseJsonOr, parseJsonWith } from "@intentic/base/json";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { type ChildSupervisor, childLookupsOf, childSupervisor, handOffRefusal, supervisorFor } from "./children.js";
import { receiptedSupervisor } from "./retries/call-receipts.js";
import { listSubagentSessions } from "./subagents.js";
import { HALF_A_MOVE } from "./child-words.js";
import { spawnCatalogText, spawnableProviders } from "./spawn-catalog.js";
import { fanoutMoves } from "./workflows/script-run-tools.js";
import { scriptRunDoor } from "./workflows/script-runs.js";
import { type Moves, movesOf, type ServerTool, subagentMoves, type ToolResult, waitMove } from "./waiting/moves.js";
import { movesRouteFor } from "./waiting/parent-forward.js";
import { shellMoves } from "./waiting/shell-moves.js";
import { backgroundJobOf } from "../tools/jobs/background-jobs.js";
import { opt } from "../../opt.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";

// The shell's door onto a conversation's moves on the work it started (`agents spawn|wait|send|…`, `contacts task`): the
// very moves its tools make (waiting/moves.ts), over the same route, so on a runner they are made at its parent
// (waiting/parent-forward.ts); a door of its own onto the engine until 2026-12-28, which that route never reached. What is
// the door's own is who may call, and the shapes the commands print.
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

/* A shell's `Idempotency-Key` names one spawn, send or cancel across its retries: a retry under the same key is answered
   with what the first call did (call-receipts.ts), and the same key asking something else is refused. Absent, each call
   acts as before. */
const IDEMPOTENCY_HEADER = "idempotency-key";

const NO_STAMP = "this shell carries no turn stamp (INTENTIC_TURN_OWNER is unset).";
const NO_AGENCY = "no turn with full agency has run on it";

// The conversation's supervisor, its moves answered once per key where the request names one.
const keyedSupervisor = (services: Services, c: Context<AppEnv>, conversationId: string): ChildSupervisor | undefined => {
    const supervisor = supervisorFor(services.conversations, conversationId);
    if (supervisor === undefined) {
        return undefined;
    }
    const deps = { conversations: services.conversations, historyRoot: services.config.historyRoot, logger: services.logger };
    return receiptedSupervisor(deps, conversationId, c.req.header(IDEMPOTENCY_HEADER), supervisor);
};

// The moves of a shell of this conversation, each made where it runs (parent-forward.ts). `children` where the
// conversation may supervise; a report comes back whole, since a shell has no ceiling to fit one under.
const shellMovesOf = (services: Services, c: Context<AppEnv>, conversationId: string, children: ChildSupervisor | undefined): Moves => {
    const { signal } = c.req.raw;
    const cwd = services.agentWorktrees.conversationDir(conversationId);
    const deps = { conversationId, conversations: services.conversations, signal, lookups: childLookupsOf(services), wholeReports: true, ...opt("children", children) };
    const own: ServerTool[] = [
        ...subagentMoves({
            ...deps,
            // A fan-out is read and stopped by a shell too, by its run id; the tool alone starts one.
            more: [...shellMoves(services, conversationId), ...(children === undefined ? [] : fanoutMoves(scriptRunDoor(services, { conversationId, cwd }), signal))],
        }),
    ];
    const route = movesRouteFor(services, { conversationId, signal, cwd });
    return movesOf(route(own, (stopped, appearMs) => waitMove({ ...deps, signal: stopped, ...opt("appearMs", appearMs) })));
};

// A move's answer as data: its first block's JSON, and what the route said beside it (a parent too old to supervise).
interface Answered {
    readonly said: Readonly<Record<string, unknown>>;
    readonly beside: string;
}
const TextSchema = z.looseObject({ type: z.literal("text"), text: z.string() });
const SaidSchema = z.record(z.string(), z.unknown());
const textsOf = (result: ToolResult): readonly string[] =>
    result.content.flatMap((block) => {
        const read = TextSchema.safeParse(block);
        return read.success ? [read.data.text] : [];
    });
const answeredOf = (result: ToolResult): Answered => {
    const [first = "", ...beside] = textsOf(result);
    return { said: parseJsonWith(first, SaidSchema) ?? { ok: false, message: first }, beside: beside.join(" ") };
};

// How a refusal reads as a status: a card now asking a person is a need left open, as `capabilities request` answers one;
// arguments the move does not take are the caller's; a parent that did not answer is neither.
const statusOf = (said: Answered["said"], malformed: boolean): 200 | 202 | 400 | 409 | 502 => {
    if (said["ok"] !== false) {
        return 200;
    }
    if (said["outcome"] === "unreachable") {
        return 502;
    }
    if (malformed || said["message"] === HALF_A_MOVE.message) {
        return 400;
    }
    return said["state"] === "open" ? 202 : 409;
};

const moved = (c: Context<AppEnv>, result: ToolResult): Response => {
    const { said, beside } = answeredOf(result);
    // The commands know a child by `id`, and the card a hand-over waits on by `open`.
    const { child, need, note, ...rest } = said;
    const notes = [note, beside].filter((part) => typeof part === "string" && part !== "").join(" ");
    const body = { ...rest, ...opt("id", child), ...opt("open", need), ...opt("note", notes === "" ? undefined : notes) };
    return c.json(body, statusOf(said, result.isError === true));
};

// One command: the move it makes, what a malformed one is told, and how its body names the move's arguments.
interface ShellDoor {
    readonly usage: string | (() => Promise<string>);
    readonly unstamped?: string;
    // Why this conversation may not make the move, where that is more than having no supervisor.
    readonly refusal?: (conversationId: string) => string | undefined;
    readonly unarmed?: string;
    readonly body: z.ZodType<Readonly<Record<string, unknown>>>;
    readonly move: (body: Readonly<Record<string, unknown>>, conversationId: string) => { readonly name: string; readonly args: Readonly<Record<string, unknown>> };
}

const named = (name: string): ShellDoor["move"] => (args) => ({ name, args });

const childRoute =
    (services: Services, door: ShellDoor) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = conversationOf(c);
        if (conversationId === undefined) {
            return c.json({ ok: false, message: `${door.unstamped ?? "No conversation"}: ${NO_STAMP}` }, 400);
        }
        const refusal = door.refusal?.(conversationId);
        const supervisor = keyedSupervisor(services, c, conversationId);
        if (refusal !== undefined || supervisor === undefined) {
            return c.json({ ok: false, message: refusal ?? door.unarmed ?? `This conversation may not supervise agents: ${NO_AGENCY}.` }, 403);
        }
        // a body that is not JSON is answered as a malformed one, just below.
        const parsed = door.body.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ ok: false, message: typeof door.usage === "string" ? door.usage : await door.usage() }, 400);
        }
        const { name, args } = door.move(parsed.data, conversationId);
        // The shell's key for this call, which a retry sent on to a parent goes out under as well (parent-forward.ts).
        const key = c.req.header(IDEMPOTENCY_HEADER);
        const made = await shellMovesOf(services, c, conversationId, supervisor).make(name, args, key === undefined ? undefined : { _meta: { "claudecode/toolUseId": key } });
        return made === undefined ? c.json({ ok: false, message: "This conversation is not offered that." }, 403) : moved(c, made);
    };

const ChildBodySchema = z.looseObject({ child: z.string().min(1) });
const CHILD_USAGE = 'Pass JSON like {"child": "sub-…"}.';

// A wait's arguments: an empty body is a wait on everything with the defaults, a malformed one is no arguments at all,
// never those defaults, or a wait meant for one child would return on any other.
const waitBody = (text: string): unknown => (text.trim() === "" ? {} : parseJsonOr(text, undefined));
const WaitBodySchema = z.looseObject({ target: z.string().min(1).optional(), targets: z.array(z.string().min(1)).optional() });

const SessionsSchema = z.object({ sessions: z.array(z.looseObject({ id: z.string() })) });

const malformedSpent =
    'Marking a model spent needs a provider and a model: pass JSON like {"provider": "cursor", "model": "claude-opus-5-5"}, or {"spent": false} to unmark.';

const createChildrenRoutes = (services: Services) => {
    // A move any shell may ask, under no arming: what could be spawned, a model marked spent, the children there are. A
    // shell naming no conversation is answered here, by a supervisor of nobody's.
    const asked = async (c: Context<AppEnv>, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolResult | undefined> => {
        const conversationId = conversationOf(c) ?? "";
        return await shellMovesOf(services, c, conversationId, childSupervisor(services, { conversationId })).make(name, args);
    };
    return {
        /** POST /children/spawn — start a child; answers `{ok:true,id}` the moment it is queued, before any wait for memory. */
        spawn: childRoute(services, {
            // Named out loud, unlike the tool's, which falls back on its turn's own: a child may not be pointed nowhere.
            body: z.looseObject({ prompt: z.string().min(1), provider: z.string().min(1), model: z.string().min(1) }),
            // The refusal includes the live catalogue, so a model isn't left guessing what's actually connected.
            usage: async () =>
                `A spawn needs a prompt, a provider and a model: pass JSON like {"prompt": "...", "provider": "...", "model": "..."}.\n\nConnected right now:\n${spawnCatalogText(await spawnableProviders(services))}`,
            unstamped: "No conversation to file the child under",
            unarmed: `This conversation may not spawn agents: ${NO_AGENCY} (or the daemon restarted since).`,
            move: named("spawn"),
        }),
        /** GET /children/providers — what a child could be started on right now, and what still has allowance. */
        providers: async (c: Context<AppEnv>): Promise<Response> => {
            // `?all=1` names every unmetered model instead of counting the tail of them.
            const all = c.req.query("all");
            const args = { rows: true, all: all !== undefined && all !== "" && all !== "0" && all !== "false" };
            const made = await asked(c, "providers", args);
            const [text = ""] = made === undefined ? [] : textsOf(made);
            // Both shapes: the CLI prints the text, anything reading this as data gets the rows. A parent from before the
            // rows answers the text alone.
            const said: Answered["said"] = made === undefined ? {} : answeredOf(made).said;
            return said["ok"] === false && said["outcome"] === "unreachable" ? c.json(said, 502) : c.json("providers" in said ? said : { text });
        },
        /**
         * POST /children/providers/spent — marks one provider's model out of allowance by hand (the last resort for a plan
         * that publishes nothing to read: Cursor, Devin), believed 24h; or unmarks it, which also takes back a provider's
         * own refusal where nothing else can (spent-by-hand.ts unmarkSpentByHand).
         */
        markSpent: async (c: Context<AppEnv>): Promise<Response> => {
            // a body that is not JSON is answered by the refusal below, which says what to send.
            const body = SaidSchema.safeParse(await c.req.json().catch(() => undefined));
            const made = body.success ? await asked(c, "spent", body.data) : undefined;
            if (made === undefined || made.isError === true) {
                return c.json({ ok: false, message: malformedSpent }, 400);
            }
            const { said } = answeredOf(made);
            const unreachable = said["outcome"] === "unreachable" ? 502 : 400;
            return c.json(said, said["ok"] === false ? unreachable : 200);
        },
        /** POST /children/wait — long-poll on this conversation's children, fan-outs and background commands. */
        wait: async (c: Context<AppEnv>): Promise<Response> => {
            const conversationId = conversationOf(c);
            if (conversationId === undefined) {
                return c.json({ outcome: "unknown-target", note: `No conversation: ${NO_STAMP}` });
            }
            const parsed = WaitBodySchema.safeParse(waitBody(await c.req.text()));
            const args = parsed.success && parsed.data.target === undefined && parsed.data.targets === undefined ? { ...parsed.data, target: "any" } : parsed.data;
            const made = args === undefined ? undefined : await shellMovesOf(services, c, conversationId, keyedSupervisor(services, c, conversationId)).make("wait", args);
            if (made === undefined || made.isError === true) {
                return c.json({ outcome: "unknown-target", note: "The wait's own arguments did not parse." }, 400);
            }
            const { said, beside } = answeredOf(made);
            return c.json(beside === "" ? said : { ...said, note: [said["note"], beside].filter((part) => typeof part === "string").join(" ") });
        },
        /** POST /children/send — steer a working child, run a follow-up turn on a settled one, or say it to a peer or a contact. */
        send: childRoute(services, {
            body: z.looseObject({ child: z.string().min(1), message: z.string().min(1) }),
            usage: 'Pass JSON like {"child": "sub-…", "message": "…"}.',
            move: named("send"),
        }),
        /** POST /children/cancel — stop a child, a fan-out by its run id, or a background command by its ID. */
        cancel: childRoute(services, {
            body: ChildBodySchema,
            usage: CHILD_USAGE,
            move: ({ child }, conversationId) =>
                typeof child === "string" && backgroundJobOf(services.conversations, conversationId, child) !== undefined
                    ? { name: "stop", args: { target: child } }
                    : { name: "cancel", args: { child } },
        }),
        /** POST /children/merge — bring a child's work held off this conversation's checkout into it, with conflict markers (child-held.ts). */
        merge: childRoute(services, { body: ChildBodySchema, usage: CHILD_USAGE, move: named("merge") }),
        /** POST /children/settle — record a held child's work as already brought into this checkout by hand. */
        settle: childRoute(services, { body: ChildBodySchema, usage: CHILD_USAGE, move: named("settle") }),
        /** POST /children/answer — settle a child's question; consent cards refuse, they are the owner's. */
        answer: childRoute(services, {
            // One of `answers` (keyed by question text) or `text` (a one-question card's shorthand).
            body: z
                .looseObject({ child: z.string().min(1), answers: z.record(z.string(), z.array(z.string())).optional(), text: z.string().min(1).optional() })
                .refine((body) => body.answers !== undefined || body.text !== undefined, { message: "answers or text required" })
                .transform(({ child, answers, text }) => ({
                    child,
                    ...(answers === undefined ? { text } : { answers: Object.entries(answers).map(([question, picks]) => ({ question, picks })) }),
                })),
            usage: 'Pass JSON like {"child": "sub-…", "answers": {"<question>": ["<pick>"]}} or {"child": "sub-…", "text": "…"}.',
            move: named("answer"),
        }),
        /** POST /children/delegate — hand a task to another sandbox: a contact, or one the person this conversation acts for is in. */
        delegate: childRoute(services, {
            body: z.looseObject({
                to: z.string().min(1),
                task: z.string().min(1),
                description: z.string().max(200).optional(),
                // As the person this conversation acts for: over their own contact there (`contacts task
                // --as-me`, links/linked-destinations.ts); left out, over the sandbox's first.
                via: z.literal("person").optional(),
            }),
            usage: 'Pass JSON like {"to": "<contact>", "task": "...", "description": "..."}; `contacts` lists them.',
            unstamped: "No conversation to file the task under",
            // Its turn's arming, and a spawned child's hand-offs staying with the lead.
            refusal: (conversationId) => handOffRefusal(services.conversations, conversationId),
            move: (body) => ({ name: "delegate", args: { ...body, via: body["via"] ?? "sandbox" } }),
        }),
        /** GET /children — this conversation's children, every kind, live first. */
        list: async (c: Context<AppEnv>): Promise<Response> => {
            const conversationId = conversationOf(c);
            // The header is the caller's to write: a member reads only the children of a conversation they may read.
            const reads = await turnReader(services, c);
            const made = conversationId === undefined || !reads(conversationId) ? undefined : await asked(c, "list", {});
            const { said } = made === undefined ? { said: { sessions: [] } } : answeredOf(made);
            const listed = SessionsSchema.safeParse(said);
            if (!listed.success) {
                return c.json(said, 502);
            }
            // What this daemon itself runs of the conversation's, which on a runner its parent's list may not hold.
            const known = new Set(listed.data.sessions.map((session) => session.id));
            const here = made === undefined ? [] : listSubagentSessions(services.conversations).filter((session) => session.conversationId === conversationId && !known.has(session.id));
            return c.json({ sessions: [...listed.data.sessions, ...here] });
        },
    };
};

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
        // A task handed to another sandbox, a contact.
        "POST /children/delegate": provenOrNone(childrenRoutes.delegate),
        "GET /children": provenOrNone(childrenRoutes.list),
    };
});
