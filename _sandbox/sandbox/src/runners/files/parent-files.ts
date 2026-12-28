import { RUNNER_FILES_DOOR_HEADER, type RunnerFilesAsk, runnerFilesUrl } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { openParentDoor, type OpenedDoor } from "../fleet/parent-fleet.js";
import type { RunnerIdentity } from "../runner-identity.js";

/** One ask of the parent's files door (runner-files.routes.ts), handed on as soon as it starts to answer. */
export type ParentFilesCall = (ask: RunnerFilesAsk, conversationId: string, body: string, signal: AbortSignal) => Promise<OpenedDoor>;

export const parentFilesCall =
    (identity: RunnerIdentity): ParentFilesCall =>
    (ask, conversationId, body, signal) =>
        openParentDoor(identity, conversationId, {
            url: runnerFilesUrl(identity.parentUrl, ask),
            door: RUNNER_FILES_DOOR_HEADER,
            signal,
            body,
            headers: { "content-type": "application/json" },
        });
