import { backlogsContract } from "@intentic/sandbox-contract/contracts/backlogs.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { provenTurnOrRefuse } from "../auth/scope/proven-turn.js";
import type { BacklogsSlice } from "./backlogs-slice.js";

const there = <T>(found: T | undefined, id: string): T => {
    if (found === undefined) {
        throw new ORPCError("NOT_FOUND", { message: `There is no backlog called "${id}".` });
    }
    return found;
};

export const createBacklogsRoutes = ({ backlogs }: BacklogsSlice) => {
    const i = implement(backlogsContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async () => ({ backlogs: [...(await backlogs.list())] })),
        get: i.get.handler(async ({ input }) => there(await backlogs.get(input.id), input.id)),
        items: i.items.handler(async ({ input: { id, ...query } }) => there(await backlogs.items(id, query), id)),
        save: i.save.handler(({ input }) => backlogs.save(input)),
        pace: i.pace.handler(async ({ input: { id, pace, group } }) => there(await backlogs.setPace(id, pace, group), id)),
        add: i.add.handler(async ({ input: { id, items } }) => there(await backlogs.add(id, items), id)),
        settle: i.settle.handler(async ({ input: { id, ...settling }, context }) =>
            there(await backlogs.settle(id, { ...settling, conversationId: context.identity === undefined ? provenTurnOrRefuse(context.headers) : undefined }), id),
        ),
        answer: i.answer.handler(async ({ input: { id, items, go } }) => there(await backlogs.answer(id, items, go), id)),
        remove: i.remove.handler(async ({ input: { id } }) => {
            there((await backlogs.remove(id)) || undefined, id);
            return { ok: true as const };
        }),
    };
};
