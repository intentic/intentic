import { DEFAULT_PUSH_REACH } from "@intentic/sandbox-contract/schemas/push";
import { awaitedOf, FINISHED_STANDS_MS } from "../../conversations/news/news-desk.js";
import { editorVisits, lastLooked, presentMembers } from "../../system/presence.js";
import type { PushSender } from "../push.js";
import { createPacedSender, type PacedSender, type PaceDeps } from "./pace.js";

/** A sender paced as composition paces it, over the real presence and with nobody having chosen anything. */
export const pacedOver = (sender: PushSender, over: Partial<PaceDeps> = {}): PacedSender =>
    createPacedSender({
        sender,
        agents: { list: () => [], entry: () => undefined },
        endings: { awaited: awaitedOf, standsMs: FINISHED_STANDS_MS },
        reach: async () => DEFAULT_PUSH_REACH,
        roster: async () => ({ callerOf: () => undefined }),
        presence: { here: presentMembers, lastLooked, visits: editorVisits },
        failed: (error) => {
            throw error;
        },
        ...over,
    });
