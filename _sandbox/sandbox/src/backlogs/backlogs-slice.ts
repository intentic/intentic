import type { CompositionCore } from "../composition.js";
import { liveRunOf } from "../conversations/actor/conversation-holdings.js";
import { notResumedDetail } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { defineInFlight } from "../seams/restart/in-flight.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineSlice } from "../seams/slice.js";
import { sandboxZone } from "../workload/zone-clock.js";
import { type Backlogs, createBacklogs } from "./backlogs-service.js";
import { fileBacklogsStore } from "./backlogs-store.js";
import { runBatch } from "./batch-turn.js";

export interface BacklogsSlice {
    // Long lists one chat works through a batch at a time (backlogs-service.ts).
    readonly backlogs: Backlogs;
}

export const backlogsSlice = defineSlice<BacklogsSlice>({
    build: ({ whole, workspace, logger }: Pick<CompositionCore, "whole" | "workspace" | "logger">) => ({
        backlogs: createBacklogs({
            store: fileBacklogsStore(workspace.root),
            logger,
            zone: () => sandboxZone(whole()),
            run: (turn) => runBatch(whole(), turn),
            busy: (conversationId) => liveRunOf(whole().conversations, conversationId) !== undefined,
            open: (conversationId) => whole().agents.entry(conversationId) !== undefined && !whole().conversations.archived(conversationId),
            nextOf: (conversationId) => whole().agents.get(conversationId)?.next,
            observeSession: (listener) => {
                const unlisten = whole().conversations.observe((id) => listener(id));
                const unbegun = whole().events.subscribe("run.began", ({ conversationId }) => listener(conversationId));
                const unsettled = whole().events.subscribe("run.settled", ({ conversationId }) => listener(conversationId));
                return () => {
                    unlisten();
                    unbegun();
                    unsettled();
                };
            },
            moved: () => publishRuntimeChange("backlogs"),
        }),
    }),
    stop: ({ backlogs }) => backlogs.stop(),
});

// A batch a restart cut goes on with the items it had not recorded; its turn, where the boot brought that back already, is
// the one it follows.
export const backlogBatchesInFlight = defineInFlight({
    name: "backlog batches",
    read: (services: BacklogsSlice) => services.backlogs.cut(),
    recover: async ({ backlogs }, left, resume) => {
        for (const id of left) {
            await backlogs.recover(id, resume.resume, resume.resume ? "" : notResumedDetail(resume));
        }
    },
});
