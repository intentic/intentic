import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import type { RoomJudgement } from "@intentic/constants/memory-room";
import { notStartedWords } from "@intentic/sandbox-contract/events/child-news";
import { liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { turnStandingOf } from "../../../conversations/actor/turn-standing.js";
import { conversationProfile } from "../../../conversations/registry/agents-store.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { deliverWake } from "../../../seams/wake-delivery.js";
import type { WorkPlace } from "../../../workload/resource-budget.js";
import { fairOrder } from "../../../workload/room-wait-queue.js";
import type { ChildRecord, DrivenTurn } from "../children.js";
import { parentOf } from "../child-records.js";
import { taskLine } from "../child-spec.js";
import { NOT_STARTED } from "../child-words.js";
import { markSubagentEndingReported, noteSpawnedChild, subagentEndingReported } from "../subagents.js";

/* A CHILD THAT CANNOT GET ROOM WAITS FOR IT, IN LINE, AND STARTS BY ITSELF. A child's turn is admitted to the box before
   it starts (children.ts), and work nobody waits on was held for room ten minutes and then turned away: "waited 10
   minutes for room and did not start: work people send gets the room first", which `wait` handed its parent as the
   child's failed ending. In the shinobi-society audit (2026-11-17) that happened at least seven times, one child four
   times in a row, on a laptop whose other sandboxes held its memory: waiting ten minutes could not change that, and each
   parent re-spawned, re-briefed or did the slice itself. A child now waits as long as ROOM_CEILING_MS, its row pending
   and saying why, since when and where it stands among the children waiting for room; it starts as soon as the box has
   room, and only past the ceiling does it end, unstarted with nothing spent, its parent woken to say so. Work people send
   still goes first: the gate keeps a person's turn's worth of room free of anything nobody waits on (memory-room.mjs). */

/** How long a child waits for room before it ends unstarted: the horizon a child refused for a spent allowance keeps by
 *  default (`CHILD_RERUN_HORIZON_HOURS`), long enough to outlast another sandbox's afternoon of builds. */
export const ROOM_CEILING_MS = 6 * 3_600_000;

// The children waiting for room now, in the order they began to, sandbox-wide; each says where it stands on its row,
// counted as the gate takes them: its parent's children take turns with every other parent's (room-wait-queue.ts).
interface Waiting {
    readonly childId: string;
    readonly parent: string | undefined;
    readonly since: number;
    readonly diagnosis: string;
    // The first short verdict's figures: free memory (undefined where nothing measures it) and what the child needs.
    readonly freeBytes: number | undefined;
    readonly needBytes: number;
    readonly note: (summary: string, waits: SubagentWait) => void;
}
const LINE: Waiting[] = [];
// What stops each child's wait: its parent's cancel, or its family's as its parent leaves.
const STOPS = new Map<string, AbortController>();

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"] as const;
const ordinal = (position: number): string => ORDINALS[position - 1] ?? `number ${String(position)}`;
const clock = (at: number): string => new Date(at).toISOString().slice(11, 16);
const hours = (ms: number): string => `${String(Math.round(ms / 3_600_000))} hours`;
const gib = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

// The figures a parent judges the wait by: free memory where it is measured, and what this child needs of it.
const roomFigures = (waiting: Pick<Waiting, "freeBytes" | "needBytes">): string =>
    waiting.freeBytes === undefined ? `${gib(waiting.needBytes)} needed` : `${gib(waiting.freeBytes)} free, ${gib(waiting.needBytes)} needed`;

// A waiting child's row summary: why it waits, since when, the figures, where it stands, and that it starts by itself.
const roomLineWords = (waiting: Pick<Waiting, "since" | "diagnosis" | "freeBytes" | "needBytes">, position: number, count: number): string =>
    `Waiting for memory since ${clock(waiting.since)} UTC (${roomFigures(waiting)})${count > 1 ? `, ${ordinal(position)} of ${String(count)} subagents waiting for room` : ""}: ${waiting.diagnosis}. ` +
    `It starts by itself as soon as there is room (it gives up after ${hours(ROOM_CEILING_MS)}); nothing is spent while it waits, and work people send gets the room first.`;

// Every waiting child's row, told where it stands now.
const renote = (): void => {
    for (const [index, waiting] of fairOrder(LINE, (entry) => entry.parent).entries()) {
        waiting.note(roomLineWords(waiting, index + 1, LINE.length), {
            on: "memory",
            needBytes: waiting.needBytes,
            ...opt("freeBytes", waiting.freeBytes),
            ...opt("place", LINE.length > 1 ? { at: index + 1, of: LINE.length } : undefined),
        });
    }
};

const leave = (childId: string): void => {
    const index = LINE.findIndex((waiting) => waiting.childId === childId);
    if (index >= 0) {
        LINE.splice(index, 1);
        renote();
    }
};

/** Stops a child's wait for room, so a cancelled child leaves the line at once rather than when room comes. */
export const stopRoomWait = (childId: string): void => STOPS.get(childId)?.abort();

export const resetRoomLineForTest = (): void => {
    LINE.length = 0;
    STOPS.clear();
};

// Why a child that waited out the ceiling did not start, as its row and its parent read it.
const ceilingWords = (waitedMs: number, diagnosis: string): string =>
    `Not started: it waited ${hours(waitedMs)} for memory and there was still no room (${diagnosis}). Nothing was spent on it, and its task is kept: ` +
    "send it a message once there is room and it starts from its task, or cancel it.";

/** Why a child's turn was not admitted: its words, and whether its parent must be woken to hear them (the ceiling). */
export interface RoomRefusal {
    readonly refused: string;
    readonly ceiling: boolean;
}

/** The first verdict on a child's room: admitted, or held, with the words its row now reads (roomLineWords). */
export type FirstRoom = { readonly admitted: true } | { readonly held: string };

/* A CHILD OF A TURN A PERSON IS WATCHING LEAVES NO PERSON'S TURN FREE BESIDE IT (2026-11-30, ADEMark C1). Work nobody
   waits on leaves a person's turn free on top of its own cost (memory-room.mjs PERSON_RESERVE_BYTES), so a person who
   writes next is not held behind it. A child whose parent's live turn has a person at its composer is that person's
   work: the reserve kept the fourth child of their own four-way fan-out waiting for a sibling to end, while they waited
   on all four. Such a child is still held when the box is short, never refused, and a child of a turn nobody watches (an
   automation's, another child's) keeps the reserve, as heavy commands do. */
const personWatches = (services: Pick<Services, "conversations">, parent: string | undefined): boolean =>
    parent !== undefined && liveRunOf(services.conversations, parent) !== undefined && turnStandingOf(services.conversations, parent)?.unattended === false;

/**
 * Admits one child turn to the box, returning its wait time or why it could not start. Admitted here, where the wait
 * can be shown on the child's row, and kept for the door, which takes this admission instead of judging the same turn a
 * second time. A child placed on a runner holds nothing here. `onFirst` hears the first verdict, so the spawn's answer
 * says whether the child started or waits for room.
 */
export const admitChildRoom = async (
    services: Pick<Services, "conversations" | "resources">,
    childId: string,
    turn: DrivenTurn,
    where: WorkPlace,
    onFirst?: (first: FirstRoom) => void,
): Promise<RoomRefusal | { readonly waitedMs: number }> => {
    const parent = parentOf(services.conversations, childId);
    turn.waits = "memory";
    const stop = new AbortController();
    STOPS.set(childId, stop);
    const onShort = (diagnosis: string, judged: RoomJudgement): void => {
        LINE.push({
            childId,
            parent,
            since: Date.now(),
            diagnosis,
            freeBytes: judged.freeBytes,
            needBytes: judged.needBytes,
            note: (summary, waits) => {
                noteSpawnedChild(services.conversations, childId, { status: "pending", summary, waits });
                onFirst?.({ held: summary });
            },
        });
        renote();
    };
    try {
        const room = await services.resources.admit({
            workload: "agentRuntime",
            attended: false,
            reserve: !personWatches(services, parent),
            owner: childId,
            where,
            forTurn: true,
            group: parent,
            wait: { onShort, deadlineMs: ROOM_CEILING_MS, signal: stop.signal },
        });
        if (room.verdict === "run") {
            onFirst?.({ admitted: true });
            if (room.waitedMs > 0) {
                noteSpawnedChild(services.conversations, childId, { status: "running", summary: "" });
            }
            return { waitedMs: room.waitedMs };
        }
        if (stop.signal.aborted) {
            return { refused: NOT_STARTED.cancelled, ceiling: false };
        }
        const diagnosis = room.verdict === "refuse" ? (room.diagnosis ?? room.message) : room.message;
        return { refused: ceilingWords(room.waitedMs, diagnosis), ceiling: true };
    } finally {
        turn.waits = undefined;
        if (STOPS.get(childId) === stop) {
            STOPS.delete(childId);
        }
        leave(childId);
    }
};

/**
 * Wakes a child's parent with the ending of a child that never started (the ceiling passed), unless a wait of the
 * parent's already took it: an unstarted child has no run, so no report of its own reaches the parent. Never throws.
 */
export const wakeParentUnstarted = async (
    services: Pick<Services, "agents" | "conversations" | "turns" | "logger">,
    childId: string,
    parent: string,
    kid: Pick<ChildRecord, "spec">,
    refused: string,
): Promise<void> => {
    const entry = services.agents.entry(parent);
    if (subagentEndingReported(services.conversations, childId) || entry === undefined || entry.archivedAt !== undefined) {
        return;
    }
    try {
        const receipt = await deliverWake(
            { turns: services.turns },
            {
                conversationId: parent,
                prompt: notStartedWords({ child: childId, title: taskLine(kid.spec) }, refused),
                voice: "sandbox",
                source: "subagents",
                profile: conversationProfile(entry),
            },
        );
        if (!("invalid" in receipt) && !("why" in receipt)) {
            markSubagentEndingReported(services.conversations, childId);
        }
    } catch (error) {
        services.logger.warn({ err: error, child: childId }, "child room: its parent could not be told it never started");
    }
};
