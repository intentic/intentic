import { appStateContract } from "@intentic/sandbox-contract/contracts/app-state.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { AppStateNotOwner, AppStateRootUnknown, AppStateSnapshotMissing } from "./app-state.js";

// Runs a call, answering the store's own refusals with the status each one is.
const refusing = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        if (error instanceof AppStateSnapshotMissing) {
            throw new ORPCError("NOT_FOUND", { message: error.message });
        }
        if (error instanceof AppStateRootUnknown) {
            throw new ORPCError("BAD_REQUEST", { message: error.message });
        }
        // A guest daemon's: the container's own daemon owns the store.
        if (error instanceof AppStateNotOwner) {
            throw new ORPCError("CONFLICT", { message: error.message });
        }
        throw error;
    }
};

// The routes the `app-state` CLI and the editor share (app-state.contract.ts).
export const createAppStateRoutes = (services: Pick<Services, "appState">) => {
    const i = implement(appStateContract).$context<OrpcContext>();
    return {
        list: i.list.handler(() => services.appState.list()),
        take: i.take.handler(({ input }) => refusing(() => services.appState.take("manual", input.note === undefined ? {} : { note: input.note }))),
        restore: i.restore.handler(({ input }) => refusing(() => services.appState.restore(input))),
    };
};
