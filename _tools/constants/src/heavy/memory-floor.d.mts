// Types for memory-floor.mjs: a held heavy command never starts below the room a person's turn needs.
import type { LearnedPrice, RoomAnswer, RoomJudgement, ShortDecision } from "../memory-room.mjs";

export const START_FLOOR_BYTES: number;
export const STUCK_MS: number;
export const EASED_BYTES: number;
export function stuckWait(options?: { readonly stuckMs?: number; readonly easedBytes?: number }): {
    readonly observe: (judged: Pick<RoomJudgement, "freeBytes" | "reservedBytes"> & { readonly running?: number }, at: number) => boolean;
};

export interface BigProcess {
    readonly pid: number;
    readonly name: string;
    readonly bytes: number;
    // The conversation it runs for (INTENTIC_TURN_OWNER), where it says.
    readonly owner: string | undefined;
}

export function belowFloor(answer: Pick<RoomAnswer, "verdict" | "freeBytes">): boolean;
// What the short-start rule reads of an answer: the daemon's, the formula's, or the facts where a hold ended.
export interface ShortFacts {
    readonly verdict: RoomAnswer["verdict"];
    readonly freeBytes: number | undefined;
    readonly stuck?: boolean | undefined;
    readonly priced?: LearnedPrice | undefined;
}
export function knownKill(answer: ShortFacts): boolean;
export function shortDecision(answer: ShortFacts, at: { readonly last: boolean }): ShortDecision;
export function biggestProcesses(count?: number, proc?: string): BigProcess[];
export function floorWords(
    label: string,
    answer: Pick<RoomAnswer, "freeBytes" | "needBytes" | "diagnosis" | "priced">,
    at: { readonly waitedMs: number; readonly ceilingMs: number; readonly biggest?: readonly BigProcess[] },
): string;
export function waitWords(
    label: string,
    answer: Pick<RoomAnswer, "verdict" | "waitedMs" | "freeBytes" | "diagnosis" | "waitedFor" | "stuck" | "priced">,
): string | undefined;
export function notStartedWords(
    label: string,
    answer: Pick<RoomAnswer, "verdict" | "freeBytes" | "diagnosis" | "priced" | "running">,
    waitedMs: number,
): string;
export function holdShort(options: {
    readonly answer: RoomAnswer;
    // `last`: no ask follows this one, so the daemon decides `start` or `stop`.
    readonly ask: (waitSeconds: number, last: boolean) => Promise<RoomAnswer>;
    readonly label: string;
    readonly ceilingSeconds: number;
    readonly say: (line: string) => void;
    readonly startedAt: number;
    readonly now?: () => number;
    readonly biggest?: () => BigProcess[];
    readonly sleep?: (ms: number) => Promise<void>;
}): Promise<RoomAnswer>;
