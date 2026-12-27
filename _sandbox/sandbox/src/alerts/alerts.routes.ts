import { alertsContract } from "@intentic/sandbox-contract/contracts/alerts.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { provenTurnOrRefuse } from "../auth/scope/proven-turn.js";
import type { Services } from "../composition.js";
import { AlertRefused, type AlertRefusalReason } from "./alerts-store.js";
import { prepareXReply, type ReplyDeps } from "./x-reply.js";

// The alerts door: the agent's CLI raises one, waits on it and says what came of it, naming
// its conversation by the header every agent CLI sends, believed only with its turn's proof (auth/scope/proven-turn.ts).
// A person lists and answers them, never an extension or a panel in their place.

const STATUS = {
    missing: "NOT_FOUND",
    over: "CONFLICT",
    full: "TOO_MANY_REQUESTS",
    long: "BAD_REQUEST",
} as const satisfies Readonly<Record<AlertRefusalReason, string>>;

const answered = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof AlertRefused) {
            throw new ORPCError(STATUS[error.reason], { message: error.message });
        }
        throw error;
    }
};

export const createAlertsRoutes = (deps: Pick<Services, "alerts"> & ReplyDeps) => {
    const { alerts } = deps;
    const i = implement(alertsContract).$context<OrpcContext>();
    // An alert is its raiser's to wait on and close: another turn naming its id reads it as none at all.
    const own = (id: string, context: OrpcContext): void => {
        const alert = alerts.get(id);
        if (alert !== undefined && alert.conversationId !== provenTurnOrRefuse(context.headers)) {
            throw new ORPCError("NOT_FOUND", { message: `No alert of this conversation is named "${id}".` });
        }
    };
    return {
        raise: i.raise.handler(async ({ input, context }) => {
            const conversation = provenTurnOrRefuse(context.headers);
            const deliver = await prepareXReply(deps, input, conversation);
            return answered(() => alerts.raise(input, conversation, deliver));
        }),
        wait: i.wait.handler(({ input, context, signal }) => {
            own(input.id, context);
            return answered(() => alerts.wait(input.id, input.seconds * 1000, signal ?? new AbortController().signal));
        }),
        done: i.done.handler(({ input, context }) => {
            own(input.id, context);
            const { id, ...outcome } = input;
            return answered(() => alerts.done(id, outcome));
        }),
        list: i.list.handler(({ context }) => alerts.list(context.identity?.email)),
        answer: i.answer.handler(({ input, context }) => answered(() => alerts.answer(input.id, input.answer, context.identity?.email))),
    };
};
