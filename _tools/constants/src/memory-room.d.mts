// Types for memory-room.mjs, the one room formula the daemon's ResourceBudget and the scripts share.
import type { CommandSignature, LearnedPrice } from "./heavy/command-peaks.mjs";

export type { CommandSignature, LearnedPrice } from "./heavy/command-peaks.mjs";
export type RoomWorkload = "agentRuntime" | "service" | "panel" | "install" | "command" | "toolchain";

export const COST_BYTES: Readonly<Record<RoomWorkload, number>>;
export const PERSON_RESERVE_BYTES: number;
export const TARGETED_RUN_BYTES: number;
// A toolchain command priced by its named shape instead of its class's cost (SIZE_BYTES): one aimed at named files,
// the editor's full typecheck, a Cargo build; or by MiB (`6144m`), what a project declares its own heavy command holds.
export type NamedRoomSize = "targeted" | "editor-typecheck" | "cargo-build";
export type RoomSize = NamedRoomSize | `${number}m`;
export const SIZE_BYTES: Readonly<Record<NamedRoomSize, number>>;
export function isRoomSize(size: string): size is RoomSize;
export const TEST_PROCESS_BYTES: Readonly<{ fanOutWorker: number; standaloneWorker: number; typecheck: number; ceiling: number }>;
export const STALL_PERCENT: number;
export const STALL_SUSTAINED_PERCENT: number;
export const RESERVATION_MS: number;
export const ROOM_SOCKET: string;
export const READING_FILES: readonly string[];

export interface MemoryReading {
    // memory.high, else memory.max, else the machine's memory; undefined where nothing bounds it. Never above the workload
    // leaf's memory.max plus what runs outside that leaf, where the leaf is bounded: admitted work runs in the leaf.
    readonly limitBytes: number | undefined;
    // Working set plus swap; undefined where nothing measures it. Free memory is counted against its resident part.
    readonly usedBytes: number | undefined;
    // The swapped part of `usedBytes`; 0 when swap is off or unaccounted.
    readonly swapBytes: number;
    // What swap can hold: memory.swap.max, never more than what is swapped plus the machine's SwapFree, nor than the
    // workload leaf's memory.swap.max plus what is swapped outside it; at a root cgroup the machine's SwapTotal.
    // Undefined where nothing bounds it. Past SWAP_FULL_SHARE of it, swap counts as used.
    readonly swapLimitBytes?: number | undefined;
    // The machine's MemAvailable, which free memory never exceeds; absent where the machine does not say.
    readonly availableBytes?: number | undefined;
    // Memory PSI `full avg10`, in percent; 0 when healthy or unreported.
    readonly stallPercent: number;
    // Memory PSI `full avg60`, in percent, from the same file; 0 when healthy or unreported.
    readonly stallSustainedPercent?: number | undefined;
    // IO PSI `full avg10` and `avg60`, in percent: the cgroup's, else the machine's; 0 when healthy or unreported.
    readonly ioStallPercent?: number | undefined;
    readonly ioStallSustainedPercent?: number | undefined;
    // memory.events `oom_kill`, cumulative; undefined without a cgroup.
    readonly oomKills: number | undefined;
    // What this kernel has free in blocks free page reporting hands back to the machine under its VM; undefined where it
    // reports none. Read only against `host`, whose agent's older figure (`vmReportableBytes`) it stands before.
    readonly reportableBytes?: number | undefined;
    // What other work on this machine took of its memory lately, expected to be taken again: kept out of the free memory
    // work nobody waits on is judged by (the daemon's workload/readings/others-growth.ts); absent, nothing is.
    readonly othersTookBytes?: number | undefined;
    // (2026-12-26) What the other sandboxes on this machine's memory pool hold for work their gates admitted and that has
    // not yet grown into memory, as the computer's daemon keeps it (schemas/room-ledger.ts in @intentic/sandbox-contract),
    // past `othersTookBytes` (the daemon keeps the larger of the two), and what work a person waits on there is short of:
    // kept out of free memory beside `othersTookBytes`; absent, nothing is.
    readonly othersHeldBytes?: number | undefined;
    // (2026-11-02) The machine this sandbox runs on, as its agent last said, added by the daemon only while that is
    // fresh; absent is "no host to answer to", never "no room". Work nobody waits on waits while it would take the host
    // under 2.5 GiB, or under `reserveBytes` where that is less (heavy/host-short.mjs).
    readonly host?: HostRoom | undefined;
}

export interface HostRoom {
    // The machine's name as the owner knows it (its device card), for the sentence a held command is given.
    readonly name: string;
    readonly availableBytes: number;
    readonly totalBytes: number;
    readonly reserveBytes: number;
    // (2026-11-26) The WSL VM's footprint in the machine's memory and the part of it free but too fragmented to hand
    // back, where that machine's agent read them: what a person is told is holding the memory. The formula reads neither.
    readonly vmBytes?: number | undefined;
    readonly vmUnusedBytes?: number | undefined;
    // (2026-11-26) The VM's free memory free page reporting already handed back to the machine: all that work started
    // inside the VM can take from it. The formula charges work at most this much against the host (`hostShortOf`) where
    // the reading has no `reportableBytes` of its own; absent too, it charges the work's whole cost.
    readonly vmReportableBytes?: number | undefined;
}

export interface ShortMemory {
    readonly limitBytes: number;
    readonly residentBytes: number;
    readonly swapBytes: number;
}

export type RoomVerdict = "run" | "wait" | "refuse";

export interface RoomJudgement {
    readonly verdict: RoomVerdict;
    readonly needBytes: number;
    readonly freeBytes: number | undefined;
    readonly reservedBytes: number;
    // Why the sandbox is short; absent on `run`.
    readonly diagnosis?: string;
    // The reading a byte shortfall was decided on; absent on a stall, whose ceiling is not what is wrong.
    readonly memory?: ShortMemory;
    // The machine under the sandbox is what holds it (`hostShortOf`), not the sandbox's own room. That machine's figure
    // reaches the daemon a heartbeat at a time, so work held on it is judged on one asked for now (resource-budget.ts).
    readonly host?: true;
    // The disk is what holds it, memory being free for it or not: the daemon lets that hold work only so long
    // (resource-budget.ts DISK_HOLD_MS).
    readonly disk?: true;
    // Everything in the sandbox is waiting on memory (the stall clauses): nothing starts short into that.
    readonly stalled?: true;
}

export interface RoomAnswer extends RoomJudgement {
    readonly waitedMs: number;
    readonly source: "daemon" | "formula";
    // Why a held command waited: the first short reading's diagnosis.
    readonly waitedFor?: string;
    // Waiting had stopped helping when the wait ended (stuckWait): nothing admitted running or reserved, no easing. The
    // daemon says it, true or false, on every answer that held a command; the formula only when it gave a wait up early.
    readonly stuck?: boolean;
    // The daemon's answer only: how many heavy commands it admitted are still running here, besides this one.
    readonly running?: number;
    // The daemon's answer to a held command still short as its wait ended, decided by `shortDecision` and acted on: `start`
    // (with what there is, its price now held in the ledger for it), `hold` (ask again) or `stop` (must not start).
    readonly decision?: ShortDecision;
    // Below the floor at its ceiling, or known to be killed if it started (heavy/memory-floor.mjs): it must not start.
    readonly notStarted?: boolean;
    // The daemon's answer only: what it priced the command at, and, where that is the command's measured peak rather
    // than its rule's price, why (learnedCostBytes).
    readonly costBytes?: number;
    readonly priced?: LearnedPrice;
}

export type ShortDecision = "start" | "hold" | "stop";
export { EASED_BYTES, fitsShort, shortDecision, STUCK_MS, stuckWait } from "./heavy/memory-floor.mjs";
export { commandSignature, familyCostBytes, LEARNED_MIN_BYTES, LEARNED_RULE, learnedCostBytes, lineSignature, lineWords, PEAK_MARGIN, peakWords } from "./heavy/command-peaks.mjs";
export { waitWords } from "./heavy/memory-floor.mjs";
export const HOST_FLOOR_BYTES: number;
export const HOST_MARGIN_BYTES: number;
export function hostFloorBytes(host: Pick<HostRoom, "reserveBytes">): number;
export function hostRoomBytes(
    host: Pick<HostRoom, "availableBytes" | "reserveBytes" | "vmReportableBytes">,
    reservedBytes?: number,
    reportableBytes?: number,
): number | undefined;

export function readingFrom(read: (path: string) => string | undefined): MemoryReading;
export function costBytesOf(workload: RoomWorkload, size?: RoomSize): number;
export function needBytes(workload: RoomWorkload, attended: boolean, size?: RoomSize, costBytes?: number, reserve?: boolean): number;
export function judge(
    reading: MemoryReading,
    request: {
        readonly workload: RoomWorkload;
        readonly attended: boolean;
        readonly reservedBytes?: number;
        readonly size?: RoomSize | undefined;
        // What this one takes, where the caller learned it (an agent's envelope), instead of its class's or size's price.
        readonly costBytes?: number | undefined;
        // Whether it must leave a person's turn (PERSON_RESERVE_BYTES) free beside it; by default, unless attended. Says
        // nothing of the verdict: short, attended work is still refused and the rest still waits.
        readonly reserve?: boolean | undefined;
        // Whether it moves enough of the disk to wait while that is saturated (`movesDisk`); by default it does not.
        readonly movesDisk?: boolean | undefined;
    },
): RoomJudgement;
export function movesDisk(rule: string): boolean;
export function freeBytesOf(reading: MemoryReading): number | undefined;
export function swapFullOf(reading: MemoryReading): boolean;
export function countedBytesOf(reading: MemoryReading): number | undefined;
export function askRoom(options?: {
    readonly workload?: RoomWorkload;
    readonly waitSeconds?: number;
    readonly label?: string;
    readonly socketPath?: string;
    readonly intervalMs?: number;
    readonly read?: () => MemoryReading;
    readonly size?: RoomSize;
    readonly pid?: number;
    // The command `pid` runs and that process's start (heavy/command-peaks.mjs queuedSignature).
    readonly signature?: CommandSignature & { readonly start: number };
    // The pool it takes a slot in once admitted, and how many of that pool run at once.
    readonly lane?: { readonly pool: string; readonly limit: number };
    // How long a wait that cannot help is kept up before it is given up (STUCK_MS).
    readonly stuckMs?: number;
    // No ask follows this one: the daemon decides a command still short `start` or `stop`, never `hold`.
    readonly last?: boolean;
}): Promise<RoomAnswer>;
export function askFree(options?: { readonly socketPath?: string; readonly read?: () => MemoryReading }): Promise<{
    readonly freeBytes: number | undefined;
    readonly source: "daemon" | "formula";
}>;
export function askFreeSync(options?: { readonly socketPath?: string }): number | undefined;
