import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";

/** The task a `task.*` payload is about, by the asking side's request id. */
export const taskNamed = (payload: S2sPayload): string | undefined => {
    switch (payload.kind) {
        case "task.request":
            return payload.requestId;
        case "task.message":
        case "task.answer":
        case "task.stop":
        case "task.update":
            return payload.task;
        default:
            return undefined;
    }
};
