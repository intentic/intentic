import type {
    CreateElicitationRequest,
    CreateElicitationResponse,
    PermissionOption,
    RequestPermissionRequest,
    RequestPermissionResponse,
    SessionUpdate,
    ToolCallUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { CANCELLED, personAnswer, type PersonDecision, pickOption } from "@intentic/acp-events/answers";
import { ELICITATION_CANCELLED, ELICITATION_DECLINED, elicitationForm } from "@intentic/acp-events/elicitation";
import { pathUnder } from "@intentic/acp-events/tool-cards";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { z } from "zod";
import { asksItself } from "./browser/tools.js";
import type { Run } from "./run.js";

// WHAT A TURN ASKS THE READER, each on the card a sandbox's turn would raise for it: whether a call may run, whether a
// plan is the right one, and the agent's own questions. Nothing on this computer contains the agent, so a call it asks
// about goes to the reader, unless they said yes to everything in the conversation; a plan and a question always do.

/** What the asks of one turn need of the turn itself. */
export interface AskScope {
    readonly publish: Run[`publish`];
    readonly park: Run[`park`];
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly mintId: () => string;
    // Whether every call is allowed without asking, read at each one: the reader may say so, or take it back, meanwhile.
    readonly allowsAll: () => boolean;
    // The reader said yes to everything, on a card.
    readonly allowAll: () => void;
    // Words given with an answer, for which the protocol's answer has no room: said into the turn, or as the next one.
    readonly say: (text: string, when: `now` | `next`) => void;
    // The reader sent a plan back: the agent stopping there is the turn's ending, not a failure of it.
    readonly planKept: () => void;
}

// What the agent has said of each call so far. An ask names its call but may leave out what an update already carried
// (Claude Code asks about a plan with no plan in the ask), so the two are read together.
type Call = Pick<ToolCallUpdate, `title` | `kind` | `rawInput` | `content` | `locations`>;
type Calls = Map<string, Call>;
const FIELDS = [`title`, `kind`, `rawInput`, `content`, `locations`] as const;
const filled = (value: unknown): boolean =>
    value !== undefined && value !== null && (Array.isArray(value) ? value.length > 0 : typeof value !== `object` || Object.keys(value).length > 0);
const merged = (known: Call | undefined, said: Call): Call => Object.assign({}, known, Object.fromEntries(FIELDS.flatMap((field) => (filled(said[field]) ? [[field, said[field]]] : []))));

/** Keeps what an update says of a call, for the ask that may follow. */
export const noteCall = (calls: Calls, update: SessionUpdate): void => {
    if (update.sessionUpdate === `tool_call` || update.sessionUpdate === `tool_call_update`) {
        calls.set(update.toolCallId, merged(calls.get(update.toolCallId), update));
    }
};

// How much of a command the card shows, as a sandbox's cards clip it.
const SHOWN_PROGRAM = 2_000;

// A command as agents put one in a call's input: a line, or the words of one, a shell run on a line reading as that line
// (Codex's adapter: `["bash", "-lc", "npm test"]`).
const SHELL_ON_A_LINE = /^(?:.*[\\/])?(?:ba|z|da|)sh(?:\.exe)?$|^(?:.*[\\/])?(?:powershell|pwsh)(?:\.exe)?$/iu;
const CommandSchema = z.union([
    z.string(),
    z.array(z.string()).transform((words) => (words.length === 3 && SHELL_ON_A_LINE.test(words[0] ?? ``) ? (words[2] ?? ``) : words.join(` `))),
]);
const CommandInputSchema = z.object({ command: CommandSchema.pipe(z.string().trim().min(1)), description: z.string().trim().min(1).optional().catch(undefined) });
const PlanInputSchema = z.object({ plan: z.string().trim().min(1) });

// The plan an ask wants a yes for, where that is what it asks: the tool that ends planning, whose call carries the plan
// as its input or its content. Starting to plan switches modes too, and carries none.
const planOf = (call: Call): string | undefined => {
    if (call.kind !== `switch_mode`) {
        return undefined;
    }
    const input = PlanInputSchema.safeParse(call.rawInput);
    if (input.success) {
        return input.data.plan;
    }
    const written = (call.content ?? []).flatMap((entry) => (entry.type === `content` && entry.content.type === `text` ? [entry.content.text] : [])).join(`\n\n`).trim();
    return written === `` ? undefined : written;
};

// The agent's own words for what an "always" would remember, as the menu row says them: "Yes, and don't ask again for
// npm test commands" is an answer to its own prompt, and here it is a choice of its own. One that says only "always" is
// given the call it is about.
const alwaysWords = (option: PermissionOption, said: string): string => {
    const words = option.name.trim().replace(/^yes\s*[,:]?\s*(?:and\s+)?/iu, ``).trim();
    return /^(?:always|allow|\s)*$/iu.test(words) ? `Don't ask again for ${said}` : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

// The card for one call: what the agent says it is for, the command itself or the file it concerns, and an "always" only
// where the agent offered one to remember. It names the call, so once allowed the call's own step is the record of it.
const permissionFrame = (asked: RequestPermissionRequest, call: Call, requestId: string, cwd: string): Extract<AgentEvent, { kind: `permission` }> => {
    const said = call.title ?? call.kind ?? `tool`;
    const command = CommandInputSchema.safeParse(call.rawInput).data;
    const card: Extract<AgentEvent, { kind: `permission` }> = {
        kind: `permission`,
        requestId,
        toolName: asked.toolCall.name ?? said,
        call: asked.toolCall.toolCallId,
    };
    if (command === undefined) {
        card.title = said;
    } else {
        card.program = { text: command.command.slice(0, SHOWN_PROGRAM), language: `bash`, truncated: command.command.length > SHOWN_PROGRAM, spans: [] };
        card.title = command.description ?? (said === command.command ? `Run a command` : said);
    }
    const location = call.locations?.[0]?.path;
    const path = location === undefined ? undefined : (pathUnder(location, cwd) ?? location);
    if (path !== undefined && !said.includes(path)) {
        card.path = path;
    }
    const always = pickOption(asked.options, [`allow_always`]);
    if (always !== undefined) {
        card.alwaysLabel = alwaysWords(always, said);
    }
    return card;
};

type PermissionReply = Extract<AgentReply, { kind: `permission` }>;
const decisionOf = (reply: PermissionReply): PersonDecision => (reply.decision === `deny` ? `deny` : reply.decision === `always` ? `always` : `once`);

// A plan for the reader's yes, on the plan card. A yes goes on in the mode that asks about each step, since the mode
// the agent's wider yeses switch to is the pill's to choose, not a plan's; what they wrote with it is said into the turn.
// A no keeps the agent planning, and what they wrote is what it plans from next.
const askPlan = async (scope: AskScope, request: RequestPermissionRequest, text: string): Promise<RequestPermissionResponse> => {
    const { publish, park } = scope;
    const requestId = scope.mintId();
    publish({ kind: `plan`, requestId, text });
    const reply = await park(requestId);
    if (reply?.kind !== `plan`) {
        publish({ kind: `resolved`, requestId });
        return CANCELLED;
    }
    publish({ kind: `resolved`, requestId, reply });
    if (!reply.approve) {
        scope.planKept();
    }
    if (reply.feedback !== undefined && reply.feedback.trim() !== ``) {
        scope.say(reply.feedback, reply.approve ? `now` : `next`);
    }
    return personAnswer(request, reply.approve ? `once` : `deny`);
};

/** Answers the agent's asks about its calls: the plan card, the permission card, or the reader's standing yes. */
export const askPermission =
    (scope: AskScope, calls: Calls) =>
    async (request: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
        if (scope.signal.aborted) {
            return CANCELLED;
        }
        const { publish, park } = scope;
        const call = merged(calls.get(request.toolCall.toolCallId), request.toolCall);
        const plan = planOf(call);
        if (plan !== undefined) {
            return askPlan(scope, request, plan);
        }
        // The browser's tools ask the reader themselves, site by site (browser/consent.ts), whatever is allowed here.
        if (scope.allowsAll() || asksItself(request.toolCall.title)) {
            return personAnswer(request, `once`);
        }
        const requestId = scope.mintId();
        publish(permissionFrame(request, call, requestId, scope.cwd));
        const reply = await park(requestId);
        if (reply?.kind !== `permission`) {
            publish({ kind: `resolved`, requestId });
            return CANCELLED;
        }
        publish({ kind: `resolved`, requestId, reply });
        if (reply.decision === `everything` && !scope.allowsAll()) {
            scope.allowAll();
        }
        return personAnswer(request, decisionOf(reply));
    };

/** A form the agent asks the reader to fill, on the question card every runtime shares. */
export const askForm =
    (scope: Pick<AskScope, `publish` | `park` | `mintId`>) =>
    async (request: CreateElicitationRequest): Promise<CreateElicitationResponse> => {
        const form = elicitationForm(request);
        if (form === undefined) {
            return ELICITATION_DECLINED;
        }
        const { publish, park } = scope;
        const requestId = scope.mintId();
        publish({ kind: `question`, requestId, questions: [...form.questions] });
        const reply = await park(requestId);
        if (reply?.kind !== `question`) {
            publish({ kind: `resolved`, requestId });
            return ELICITATION_CANCELLED;
        }
        publish({ kind: `resolved`, requestId, reply });
        return form.answer(reply);
    };
