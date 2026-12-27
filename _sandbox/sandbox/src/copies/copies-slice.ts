import { join } from "node:path";
import { keptKey } from "../auth/signed-payload.js";
import type { CompositionCore, Services } from "../composition.js";
import { daemonAddressing } from "../s2s/s2s-slice.js";
import { hostUrl } from "../s2s/s2s-wiring.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { holdWork } from "../seams/restart/work-holds.js";
import { defineSlice } from "../seams/slice.js";
import { loadOrMintKey } from "../store/plain-files/minted-key.js";
import { readPlatformRow } from "../store/platform/platform-row.js";
import { type CopiesEngine, createCopiesEngine } from "./engine/copies-engine.js";
import { copyThreads } from "./engine/threads/copy-threads.js";
import { copyKinds } from "./kinds/kinds.js";

// Copying between this sandbox and another of its owner's, as a member of the daemon's services (`services.copies`).

export interface CopiesSlice {
    readonly copies: CopiesEngine;
}

export const COPIES_KEY_FILE = "copies.key";

export const copiesSlice = defineSlice<CopiesSlice>({
    build: ({ config, authRoot, logger, whole }: Pick<CompositionCore, "config" | "authRoot" | "logger" | "whole">) => {
        const { problem, addressIo } = daemonAddressing(config);
        return {
            copies: createCopiesEngine({
                kinds: () => copyKinds(whole()),
                historyRoot: config.historyRoot,
                workspaceRoot: config.workspaceRoot,
                identity: () => whole().s2sIdentity,
                sandboxId: async () => await readPlatformRow(config.historyRoot),
                policy: async () => await whole().orgPolicy.current(),
                key: keptKey(async () => await loadOrMintKey(join(authRoot, COPIES_KEY_FILE))),
                network: {
                    urlOf: hostUrl,
                    hostProblem: problem,
                    fetchIdentity: addressIo.fetchIdentity,
                    // Not the kept HTTP/2 connections messages go over (s2s/h2-pool.ts): those hold an answer whole before
                    // handing it on, and one connection's window would be shared by every stream of a copy.
                    fetch: async (url, init) => await fetch(url, init),
                },
                threads: copyThreads(),
                hold: (label) => holdWork("Copy", label),
                changed: () => publishRuntimeChange("copies"),
                now: Date.now,
                logger,
            }),
        };
    },
    stop: async ({ copies }) => await copies.stop(),
});

/** Goes on with the copies the last process left, once the stores their kinds write are open. */
export const startCopies = (services: Pick<Services, "copies" | "logger">): void => {
    void services.copies.resume().catch((error: unknown) => services.logger.warn({ err: error }, "copies: going on with earlier copies failed"));
};
