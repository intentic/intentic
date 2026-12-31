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
import { conversationLiveTaint, conversationTaintSource, conversationTainted, taintWords } from "../guard/turn-taint.js";
import { answerResponse, type CliAnswer, jsonAnswer, refusalAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { relayMoveToParent } from "../runners/fleet/parent-fleet.js";
import { leftBehind } from "../runners/move/move-here.js";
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
     4. the owner's `sandbox.manage`, or for a `card` press a person each time, and no standing yes in its place. So too for
        one that would lose something for good where it stands now (`losingOf`), whatever it is on any other day.
   A request let through is marked (auth/pressed.ts), so the handler's own gate on a person's bearer passes it, and the audit
   trail names the conversation. A press on a runner is refused: its daemon runs turns for the sandbox it belongs to, whose
   conversations, extensions and runners are not there to act on. All but one: a conversation asking to come off its runner,
   which that sandbox answers and does once the turn is over (loops/asked-move.ts). */

let pressable: ReadonlyMap<string, PressRoute> | undefined;

/** Every action an agent may press, by name. Read off the contract by the first press: at the daemon's start it took 29 ms (2026-12-31). */
export const presses = (): ReadonlyMap<string, PressRoute> => (pressable ??= pressRoutes(sandboxContract));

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

/** Moving a conversation off its runner: the one press whose case is never left out, since the chat it moves says it. */
const MOVE_HERE = "agents.moveHere";

const WHY_ASKED = `The chat says who moved it and why: run it again with \`--why "..."\`.`;

// What a press would lose for good as things stand, by action: such a press waits for a person on any posture.
const LOSES: Partial<Record<string, (services: Services, input: Readonly<Record<string, unknown>>) => string | undefined>> = {
    [MOVE_HERE]: (services, { id }) => {
        const entry = typeof id === "string" ? services.agents.entry(id) : undefined;
        return entry === undefined ? undefined : leftBehind(services, entry);
    },
};
const losingOf = (services: Services, route: Pick<PressRoute, "name">, input: Readonly<Record<string, unknown>>): string | undefined => LOSES[route.name]?.(services, input);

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

interface Press {
    readonly route: PressRoute;
    // The request's own path, which the route's reach is read by.
    readonly path: string;
    readonly input: Readonly<Record<string, unknown>>;
    readonly conversationId: string;
    readonly why: string | undefined;
    readonly signal: AbortSignal;
    // What first brought outside content into its turn, as it stands when it is asked.
    readonly source: () => string | undefined;
}

const askFor = (services: Services, press: Press, vouchedFor: boolean): PersonAsk => {
    const { input, conversationId, why } = press;
    const words = pressWords(press.route, input);
    const loses = losingOf(services, press.route, input);
    const route: PressRoute = loses === undefined ? press.route : { ...press.route, press: "card" };
    const { title, description } = pressCard({ route, input, why, loses, titleOf: (id) => services.agents.entry(id)?.social.title?.text });
    const source = press.source();
    // A press that always asks says what its turn had read, since no guardrail weighed it.
    const read = route.press === "card" && source !== undefined ? `This turn took in outside content: ${taintWords(source)}.` : undefined;
    const byGuardrails = route.press !== "card" && vouchedFor;
    return {
        gate: "manage",
        conversationId,
        onlyNamed: true,
        key: [route.name, canonicalJson(JSON.parse(JSON.stringify(input)))].join("\u0000"),
        words,
        standing: !byGuardrails ? "none" : route.press === "lasting" ? "mark" : "any",
        wait: { signal: press.signal },
        ...(byGuardrails
            ? { rule: () => services.guardrails.resolve("sandbox.manage", { tainted: press.source() !== undefined, risky: route.press === "lasting" }) }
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

// One press judged: the conversations it names, whom it acts for, and the owner's answer. What refuses it, or that it goes.
const settled = async (services: Services, deps: AskDeps, press: Press): Promise<CliAnswer | "goes"> => {
    const { route, conversationId } = press;
    const named = conversationsIn(services, press.input);
    const reads = await conversationTurnReader(services, conversationId);
    const hidden = named.find((id) => !reads(id));
    if (hidden !== undefined) {
        return refusalAnswer(403, "not_yours", `The conversation "${hidden}" is not one the people this turn works for may all open.`);
    }
    noteAudit({ actor: { kind: "agent", conversationId }, details: { pressed: route.name } });
    const asked = await askPerson(deps, askFor(services, press, await vouched(services, conversationId, route, press.path, named)));
    if (!asked.yes) {
        return cliRefusalOf(asked);
    }
    noteAudit({ details: { allowedBy: asked.approvedBy ?? asked.by } });
    return "goes";
};

const OLDER_SANDBOX = "The sandbox this runner works for takes no such ask from here: it is on an older build, or did not place this conversation on this runner. A person there moves it with Move here.";

// A press made on a runner: the turn's own conversation asking to come off it goes to the sandbox it runs for, and the rest
// is that sandbox's alone.
const onRunner = async (services: Services, c: Context<AppEnv>, press: Pick<Press, "route" | "path" | "conversationId" | "why">): Promise<Response> => {
    const { route, conversationId, why } = press;
    if (route.name !== MOVE_HERE || pathOf(route.path, press.path)["id"] !== conversationId) {
        return answerResponse(
            c,
            refusalAnswer(
                409,
                "on_a_runner",
                `This turn runs on a runner, and \`${route.name}\` acts on the sandbox it runs for, which only a turn there reaches. \`manage ${MOVE_HERE} id=self --why "..."\` moves this conversation there once this turn ends.`,
            ),
        );
    }
    if (why === undefined) {
        return answerResponse(c, refusalAnswer(400, "invalid_request", WHY_ASKED));
    }
    const answer = await relayMoveToParent(services, { conversationId, why, turn: conversationLiveTaint(conversationId), signal: c.req.raw.signal });
    return answer ?? answerResponse(c, refusalAnswer(409, "on_a_runner", OLDER_SANDBOX));
};

// What a turn that runs on a runner had taken in, for one this sandbox cannot see.
const UNSEEN = "whatever its turn on the runner read, which this sandbox cannot see";

/**
 * The gate for a turn on a runner asking for its own conversation to move here (runners/fleet/runner-fleet.routes.ts): the
 * one a turn here meets for the same press. `turn` is what that turn had taken in, as its runner read it. Answers the
 * refusal, or the ask as it goes: its case, and what brought outside content into its turn.
 */
export const mayLeaveRunner = async (
    services: Services,
    ask: { readonly conversationId: string; readonly why: string; readonly turn: { readonly source: string | undefined } | undefined; readonly signal: AbortSignal },
    deps: AskDeps = askDepsOf(() => services),
): Promise<CliAnswer | { readonly why: string; readonly source: string | undefined }> => {
    const { conversationId, turn, signal } = ask;
    const why = ask.why.slice(0, WHY_MAX);
    const route = presses().get(MOVE_HERE);
    if (route === undefined || turnStandingOf(services.conversations, conversationId)?.powers.sandbox === false) {
        return refusalAnswer(403, "withheld", "This turn's role leaves managing the sandbox out.");
    }
    const path = route.path.replace("{id}", encodeURIComponent(conversationId));
    const source = () => conversationTaintSource(conversationId) ?? (turn === undefined ? UNSEEN : turn.source);
    const answer = await settled(services, deps, { route, path, input: { id: conversationId }, conversationId, why, signal, source });
    return answer === "goes" ? { why, source: source() } : answer;
};

/** The gate, in front of every route: an agent's press waits here for its answer, and anything else passes untouched. */
export const agentPresses = (services: Services, deps: AskDeps = askDepsOf(() => services)): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
        // The path the token was admitted on, so nothing is let in there and missed here.
        const path = routedPath(c.req.path);
        const served = sandboxRouteFor(c.req.method, path);
        const route = served === undefined || (c.req.header("x-intentic-agent") ?? "") === "" ? undefined : presses().get(served.name);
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
        if (turnStandingOf(services.conversations, conversationId)?.powers.sandbox === false) {
            return answerResponse(c, refusalAnswer(403, "withheld", "This turn's role leaves managing the sandbox out."));
        }
        const why = whyOf(c.req.header(MANAGE_WHY_HEADER));
        if (services.runnerParent.current !== undefined) {
            return onRunner(services, c, { route, path, conversationId, why });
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
        if (route.name === MOVE_HERE && why === undefined) {
            return answerResponse(c, refusalAnswer(400, "invalid_request", WHY_ASKED));
        }
        const source = () => conversationTaintSource(conversationId);
        const answer = await settled(services, deps, { route, path, input: read.input, conversationId, why, signal: c.req.raw.signal, source });
        if (answer !== "goes") {
            return answerResponse(c, answer);
        }
        markPressed(c.req.raw.headers, { conversationId, ...opt("why", why) });
        return next();
    };
};
