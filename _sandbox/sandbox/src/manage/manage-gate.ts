import { sandboxContract, sandboxRouteFor } from "@intentic/sandbox-contract";
import { type PressRoute, pressRoutes, type RequestParts } from "@intentic/sandbox-contract/protocol/agent-presses";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../app-env.js";
import { canonicalJson } from "../audit/audit-chain.js";
import { noteAudit } from "../audit/audit-http.js";
import { routedPath } from "../auth/grants.js";
import { markPressed } from "../auth/pressed.js";
import { conversationTurnReader, turnPeople } from "../auth/scope/turn-reader.js";
import type { Services } from "../composition.js";
import { turnStandingOf } from "../conversations/actor/turn-standing.js";
import { askDepsOf } from "../conversations/asks/ask-calls.js";
import { type AskDeps, askPerson, cliRefusalOf, type PersonAsk } from "../guard/ask-person.js";
import { conversationTaintSource, conversationTainted, taintWords } from "../guard/turn-taint.js";
import { answerResponse, jsonAnswer, refusalAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { provenTurnOf } from "../seams/workload-stamp.js";
import { pressCall, pressCard, pressWords } from "./manage-words.js";

/* WHAT A PERSON DOES IN THE EDITOR, DONE BY AN AGENT (2026-12-28). Adding a runner, landing a conversation, updating an
   extension: each is a route the editor's button calls, and each used to refuse every agent before anyone was asked, whatever
   the owner's guardrails said. The agent then told its person which button to look for. Now such a route says in the contract
   what an agent's press on it waits for (route-meta.ts `AgentPress`), and this gate, in front of all of them, settles it:
     1. the turn, by its proof (seams/workload-stamp.ts): a press is always some conversation's, never the sandbox's own;
     2. what it names: a turn presses only on conversations it may read (auth/scope/turn-reader.ts);
     3. whom it acts for: a person who may not press the button themselves does not get it pressed by their agent. Such a
        press is put to someone who may, on a card, whatever the guardrails say;
     4. the owner's `sandbox.manage`, or for a `card` press a person each time, and no standing yes in its place.
   A request let through is marked (auth/pressed.ts), so the handler's own gate on a person's bearer passes it, and the audit
   trail names the conversation. A press on a runner is refused: its daemon runs turns for the sandbox it belongs to, whose
   conversations, extensions and runners are not there to act on. */

const PRESSES = pressRoutes(sandboxContract);

/** Every action an agent may press, by name. */
export const presses = (): ReadonlyMap<string, PressRoute> => PRESSES;

/** The header the `manage` command carries the agent's case in, URI-encoded: a route's own body is the action's alone. */
export const MANAGE_WHY_HEADER = "x-intentic-manage-why";
const WHY_MAX = 280;

const whyOf = (raw: string | undefined): string | undefined => {
    if (raw === undefined || raw === "") {
        return undefined;
    }
    try {
        const why = decodeURIComponent(raw).trim();
        return why === "" ? undefined : why.slice(0, WHY_MAX);
    } catch {
        // not percent-encoded: said as it came
        return raw.trim().slice(0, WHY_MAX);
    }
};

// The `{param}`s of the route's path, filled from the request's.
const pathOf = (template: string, path: string): Record<string, string> => {
    const got = path.split("/");
    return Object.fromEntries(template.split("/").flatMap((part, index) => (part.startsWith("{") ? [[part.slice(1, -1), decodeURIComponent(got[index] ?? "")] as const] : [])));
};

// Read off a copy, since the handler reads the request itself. A body that is not a JSON object is no input any of these
// routes takes.
const bodyOf = async (c: Context<AppEnv>): Promise<RequestParts["body"] | undefined> => {
    const text = await c.req.raw.clone().text();
    if (text.trim() === "") {
        return {};
    }
    try {
        const body: unknown = JSON.parse(text);
        return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
};

// The conversations an action names: its `id` or `ids`, where they are conversations of this sandbox.
const conversationsIn = (services: Pick<Services, "agents">, { id, ids }: Readonly<Record<string, unknown>>): string[] =>
    [id, ...(Array.isArray(ids) ? ids : [])].filter((named): named is string => typeof named === "string" && services.agents.entry(named) !== undefined);

/**
 * Whether everyone the turn acts for could press this themselves. One below Full access may have it pressed only where the
 * route is open to them and it touches no conversation but their agent's own. A loopback daemon has one person, the owner.
 */
const vouched = async (services: Services, conversationId: string, route: PressRoute, path: string, named: readonly string[]): Promise<boolean> => {
    if (services.auth === undefined) {
        return true;
    }
    const people = await turnPeople(services, conversationId);
    return people.every(
        (person) =>
            memberRefusal(person, route.method, path) === undefined &&
            (tierAtLeast(person.tier, "maintainer") || named.every((id) => id === conversationId)),
    );
};

/** What a press answers now for a turn whose people could make it themselves, before any card: what `manage` lists beside each. */
export const pressRule = async (services: Pick<Services, "guardrails">, route: Pick<PressRoute, "press">, conversationId: string | undefined): Promise<GuardrailRule> =>
    route.press === "card"
        ? "ask"
        : (await services.guardrails.resolve("sandbox.manage", { tainted: conversationId !== undefined && conversationTainted(conversationId), risky: route.press === "lasting" })).rule;

const askFor = (
    services: Services,
    c: Context<AppEnv>,
    press: { readonly route: PressRoute; readonly input: Readonly<Record<string, unknown>>; readonly conversationId: string; readonly vouched: boolean },
): PersonAsk => {
    const { route, input, conversationId } = press;
    const words = pressWords(route, input);
    const why = whyOf(c.req.header(MANAGE_WHY_HEADER));
    const { title, description } = pressCard({ route, input, why, titleOf: (id) => services.agents.entry(id)?.social.title?.text });
    const source = conversationTaintSource(conversationId);
    // A press that always asks says what its turn had read, since no guardrail weighed it.
    const read = route.press === "card" && source !== undefined ? `This turn took in outside content: ${taintWords(source)}.` : undefined;
    const byGuardrails = route.press !== "card" && press.vouched;
    return {
        gate: "manage",
        conversationId,
        onlyNamed: true,
        key: [route.name, canonicalJson(JSON.parse(JSON.stringify(input)))].join("\u0000"),
        words,
        standing: !byGuardrails ? "none" : route.press === "lasting" ? "mark" : "any",
        wait: { signal: c.req.raw.signal },
        ...(byGuardrails
            ? { rule: () => services.guardrails.resolve("sandbox.manage", { tainted: conversationTainted(conversationId), risky: route.press === "lasting" }) }
            : {}),
        judge: () => ({
            card: {
                kind: "permission",
                toolName: `manage.${route.name}`,
                title,
                displayName: route.summary,
                description: read === undefined ? description : `${description} ${read}`,
            },
            need: () => ({
                title,
                ...opt("why", why),
                call: { gate: "manage", action: route.name, text: pressCall(route, input) },
                useCase: "sandbox.manage",
            }),
        }),
    };
};

/** The gate, in front of every route: an agent's press waits here for its answer, and anything else passes untouched. */
export const agentPresses = (services: Services, deps: AskDeps = askDepsOf(() => services)): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
        // The path the token was admitted on, so nothing is let in there and missed here.
        const path = routedPath(c.req.path);
        const served = sandboxRouteFor(c.req.method, path);
        const route = served === undefined || (c.req.header("x-intentic-agent") ?? "") === "" ? undefined : PRESSES.get(served.name);
        if (route === undefined) {
            return next();
        }
        const turn = provenTurnOf((name) => c.req.header(name));
        if ("refusal" in turn) {
            return answerResponse(c, refusalAnswer(403, "unproven", `Refused: ${turn.refusal}.`));
        }
        const { conversationId } = turn;
        if (conversationId === undefined) {
            return answerResponse(c, refusalAnswer(409, "no_conversation", `\`${route.name}\` is something a person does in the editor, and an agent does it from its own turn: this shell names none.`));
        }
        if (services.runnerParent.current !== undefined) {
            return answerResponse(c, refusalAnswer(409, "on_a_runner", `This turn runs on a runner, and \`${route.name}\` acts on the sandbox it runs for, which only a turn there reaches.`));
        }
        if (turnStandingOf(services.conversations, conversationId)?.powers.sandbox === false) {
            return answerResponse(c, refusalAnswer(403, "withheld", "This turn's role leaves managing the sandbox out."));
        }
        const body = await bodyOf(c);
        if (body === undefined) {
            return answerResponse(c, refusalAnswer(400, "invalid_request", "The body is a JSON object of the action's inputs."));
        }
        // Judged before anybody is asked, so a call that could not work raises no card.
        const read = route.read({ path: pathOf(route.path, path), query: c.req.query(), body });
        if ("issues" in read) {
            return answerResponse(c, jsonAnswer(400, { message: "Input validation failed", data: { issues: read.issues } }));
        }
        const { input } = read;
        const named = conversationsIn(services, input);
        const reads = await conversationTurnReader(services, conversationId);
        const hidden = named.find((id) => !reads(id));
        if (hidden !== undefined) {
            return answerResponse(c, refusalAnswer(403, "not_yours", `The conversation "${hidden}" is not one the people this turn works for may all open.`));
        }
        noteAudit({ actor: { kind: "agent", conversationId }, details: { pressed: route.name } });
        const asked = await askPerson(deps, askFor(services, c, { route, input, conversationId, vouched: await vouched(services, conversationId, route, path, named) }));
        if (!asked.yes) {
            return answerResponse(c, cliRefusalOf(asked));
        }
        noteAudit({ details: { allowedBy: asked.approvedBy ?? asked.by } });
        markPressed(c.req.raw.headers, conversationId);
        return next();
    };
};
