import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BacklogItemAdd } from "@intentic/sandbox-contract/schemas/backlogs";
import { UTC } from "@intentic/sandbox-contract/time/zone";
import type { SliceFakeContext } from "../harness/slice-fake.testing.js";
import type { BatchEnd } from "./backlog-rules.js";
import { type Backlogs, type BacklogsDeps, type BatchTurn, createBacklogs } from "./backlogs-service.js";
import type { BacklogsSlice } from "./backlogs-slice.js";
import { fileBacklogsStore } from "./backlogs-store.js";

// Backlogs as suites stand them up: the real store under a folder and the real rules, with whatever turn a suite hands a
// batch. Not part of the build.

export const backlogsAt = (root: string, over: Partial<BacklogsDeps> = {}): Backlogs =>
    createBacklogs({
        store: fileBacklogsStore(root, over.now),
        logger: { info: () => {}, warn: () => {} },
        zone: async () => UTC,
        run: async () => ({ kind: "ended" }),
        busy: () => false,
        open: () => true,
        nextOf: () => undefined,
        observeSession: () => () => {},
        moved: () => {},
        ...over,
    });

export const backlogsSliceFake = (context: SliceFakeContext): BacklogsSlice => ({ backlogs: backlogsAt(join(context.historyRoot, "backlogs", randomUUID())) });

export const day = (date: string): number => Date.parse(`${date}T12:00:00Z`);

export const item = (id: string, over: Partial<BacklogItemAdd> = {}): BacklogItemAdd => ({ id, title: `Item ${id}`, at: day("2026-07-01"), ...over });

/** The item ids a batch was handed, in the order its brief names them. */
export const handed = ({ prompt }: Pick<BatchTurn, "prompt">): string[] => [...prompt.matchAll(/^- id: (.+)$/gmu)].map(([, id]) => id ?? "");

/** A batch's agent that records what `verdict` says of each item it was handed. */
export const agentWho =
    (backlogs: () => Backlogs, verdict: (id: string) => "done" | "nothing" | "ask" | undefined, seen: string[][] = []) =>
    async (turn: BatchTurn): Promise<BatchEnd> => {
        const ids = handed(turn);
        seen.push(ids);
        for (const id of ids) {
            const state = verdict(id);
            if (state !== undefined) {
                await backlogs().settle(turn.backlog.id, { items: [id], state, note: `${id} is ${state}`, conversationId: turn.conversationId });
            }
        }
        return { kind: "ended" };
    };
