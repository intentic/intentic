import { errorMessage } from "@intentic/base/errors";
import { extensionIdOf } from "@intentic/extension-manifest";
import { sandboxRouteAllowed } from "@intentic/extension-manifest/permissions";
import {
    type ExtensionAttempt,
    type ExtensionAttemptAsk,
    ExtensionAttemptAskSchema,
    type ExtensionOwedAnswer,
    ExtensionOwedAnswerSchema,
    type ExtensionOwedAsk,
    ExtensionOwedChangedSchema,
    type ExtensionProblem,
} from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/headers";
import { AgentRunSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import type { Context } from "hono";
import type { z } from "zod";
import { STOP_WAIT_MS } from "../../agent/run/frames/stop-grace.js";
import { startsUnasked } from "../../capabilities/extension-inventory/declared-roles.js";
import { actingContext, sayAtAgentDoor } from "../../agent/routes/agent.routes.js";
import { type AppEnv, buildOrpcContext, contextAs, type OrpcContext } from "../../app-env.js";
import { toolActor } from "../../auth/actor.js";
import { type InstalledExtension, installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { archiveOnPress } from "../../conversations/registry/archive-press.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { opt } from "../../opt.js";
import { BACKEND_HOST_HEADER } from "../backend/backend-host-config.js";
import { backendDown } from "../backend/extension-mcp.js";
import { bodyOf } from "../runtime/own-doors.js";
import { ownDoor } from "../runtime/calling-extension.js";
import { type AttemptTurn, createProblems, type ProblemsDeps, type ProblemSource } from "./problems.js";

/* THE DOORS OF `api.problems` (problems.ts), reached by every extension's own token undeclared in `permissions.daemon`
   (extension-manifest's EXTENSION_OWN_ROUTES), save that both put agents to work, the power `POST /agent` is, and need it
   declared. Both ways in start their turn through that route's own door (agent.routes.ts sayAtAgentDoor): a press
   as whoever the request vouches for, held to their access, and a start nobody pressed for as the extension. */

// Which problems are owed is a reading of the source's own board; the brief of one may read a forge or a whole CI log.
const OWED_DEADLINE_MS = 30_000;
const OPEN_DEADLINE_MS = 2 * 60_000;

// What a source's backend answers through the host's `POST /problems/<id>` door (backend-host-doors.ts); undefined when it
// serves none (switched off, or not activated yet).
const askSource = async ({ extensionBackend }: Pick<Services, "extensionBackend">, source: ProblemSource, open?: string): Promise<ExtensionOwedAnswer | undefined> => {
    const backend = extensionBackend.proxyTarget();
    if (backend === undefined) {
        throw new Error(backendDown(extensionBackend));
    }
    const answered = await fetch(`http://127.0.0.1:${backend.port}/problems/${encodeURIComponent(source.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json", [BACKEND_HOST_HEADER]: backend.hostToken },
        body: JSON.stringify({ job: source.job, open } satisfies ExtensionOwedAsk),
        signal: AbortSignal.timeout(open === undefined ? OWED_DEADLINE_MS : OPEN_DEADLINE_MS),
    });
    if (answered.status === 404) {
        return undefined;
    }
    if (!answered.ok) {
        throw new Error(`its backend answered ${answered.status}: ${(await answered.text()).slice(0, 300)}`);
    }
    return ExtensionOwedAnswerSchema.parse(await answered.json());
};

// What rides a press besides the words, as POST /agent's body spells it.
type Press = Omit<z.input<typeof AgentRunSchema>, keyof AttemptTurn>;

/** What a run button was pressed with: a model picked at its caret, and the booking of a spent allowance's reopen. */
export type AttemptPress = Pick<ExtensionAttemptAsk, "pick" | "sendAt" | "sendAtReopen">;

const pressOf = ({ pick, sendAt, sendAtReopen }: AttemptPress): Press => ({ ...pick, ...opt("sendAt", sendAt), ...(sendAtReopen === true ? { sendAtReopen } : {}) });

// The turn through POST /agent's own door, held to the shape that route's body is.
const sayAs = async (services: Services, context: OrpcContext, press: Press, turn: AttemptTurn) => {
    const asked = AgentRunSchema.safeParse({ ...press, ...turn });
    if (!asked.success) {
        throw new Error(asked.error.issues[0]?.message ?? "not a turn the sandbox takes");
    }
    return sayAtAgentDoor(services, context, asked.data);
};

/** What putting agents on problems asks of the rest of the daemon. */
export const problemsDeps = (services: Services): ProblemsDeps => ({
    services,
    night: services.findings,
    stop: async (conversationId) => {
        await services.turns.stop({ conversationId, live: true });
    },
    archive: async (conversationId) => (await archiveOnPress(services, [conversationId], Date.now, STOP_WAIT_MS)).failed[0]?.reason,
    onLadder: (job) => startsUnasked(services, job),
    owed: async (source) => {
        const answer = await askSource(services, source);
        return answer === undefined ? undefined : (answer.owed ?? []);
    },
    open: async (source, open) => (await askSource(services, source, open))?.problem,
    say: async (source, turn) => {
        const extension = (await installedExtensions(services)).find(({ id }) => id === source.id);
        if (extension === undefined) {
            throw new Error(`no installed extension "${source.id}"`);
        }
        const headers = new Headers({ [EXTENSION_TOKEN_HEADER]: services.extensionBackend.grantFor(extension) });
        return sayAs(services, contextAs(toolActor("extension"), { headers, method: "POST", url: "/agent" }), {}, turn);
    },
});

/** A person's press on a failure the sandbox found itself: an agent on it as whoever pressed, held to their access. The
 *  press arrives at a route of its own, so the floor POST /agent is held to is asked for here. */
export const pressedFix = (services: Services) => {
    const problems = createProblems(problemsDeps(services));
    return async (context: OrpcContext, problem: ExtensionProblem, job: string, press: AttemptPress = {}, mode?: FixResume): Promise<ExtensionAttempt> => {
        const refused = memberRefusal(context.actor.reach, "POST", "/agent");
        return refused === undefined
            ? problems.start(problem, job, mode, (turn) => sayAs(services, context, pressOf(press), turn))
            : { kind: "refused", reason: refused.error };
    };
};

export const problemRawRoutes = defineRawRoutes((services: Services) => {
    const problems = createProblems(problemsDeps(services));
    // A door for the calling extension, which may start agents.
    const finderDoor = (answer: (c: Context<AppEnv>, extension: InstalledExtension) => Promise<Response>) =>
        ownDoor(services, async (c, extension) =>
            sandboxRouteAllowed(extension.manifest.permissions?.daemon ?? [], "POST", "/agent")
                ? answer(c, extension)
                : c.json({ error: `extension "${extension.id}" did not declare "POST /agent" in permissions.daemon, so it puts no agent on anything` }, 403),
        );
    return {
        "POST /extension/problems/attempts": finderDoor(async (c) => {
            const asked = await bodyOf(c, ExtensionAttemptAskSchema);
            if (!asked.success) {
                return c.json({ error: `not a problem to put an agent on: ${asked.error.issues[0]?.message ?? "the body does not parse"}` }, 400);
            }
            const { job, problem, mode } = asked.data;
            const press = pressOf(asked.data);
            const context = buildOrpcContext(c);
            try {
                // Whoever pressed is held to their access before the earlier attempt is touched, and again as the turn starts.
                await actingContext(services, context);
            } catch (error) {
                return c.json({ kind: "refused", reason: errorMessage(error) } satisfies ExtensionAttempt);
            }
            return c.json((await problems.start(problem, job, mode, (turn) => sayAs(services, context, press, turn))) satisfies ExtensionAttempt);
        }),
        "POST /extension/problems/owed": finderDoor(async (c, extension) => {
            const asked = await bodyOf(c, ExtensionOwedChangedSchema);
            if (!asked.success) {
                return c.json({ error: "this carries { job }, the job its agents run as" }, 400);
            }
            problems.owedChanged({ id: extension.id, extension: extensionIdOf(extension.manifest), job: asked.data.job });
            return c.json({ ok: true });
        }),
    };
});
