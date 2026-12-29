import { dirname } from "node:path";
import { briefDuration } from "@intentic/base/format";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { profileOf, type TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { WatchOutcome } from "@intentic/sandbox-contract/events/transcript";
import { timeUpPrompt, watchWakePrompt } from "@intentic/sandbox-contract/events/watch-wake";
import type { JournalledWatch } from "../../store/journals/watch-journal.js";
import type { CheckOptions, CheckResult, WatchPlacement } from "./watch-check.js";

// What one armed watch is, and everything read off it alone: how it is checked, when it has ended, what its wake says and
// how it is written down for a restart and read back. Arming, pacing and firing it are watchers.ts.

export interface WatcherSpec {
    readonly conversationId: string;
    // Exits 0 when the condition is met, non-zero while still waiting. The agent authors it; the daemon runs it.
    readonly command: string;
    // The agent's one line on what it is waiting for, shown in the wake and in logs.
    readonly note: string;
    readonly intervalSeconds?: number;
    readonly timeoutSeconds?: number;
    // Where and with what the check runs: the turn's effective tree and its capability credentials.
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    // An isolated conversation's world, rebuilt for every check; absent for the workspace root.
    readonly placement?: WatchPlacement;
    // The source a fetching check's output is outside content from.
    readonly outside?: string;
    // A local file whose appearance is the condition moving: checked at once, the interval only the floor. Only a watch
    // on a job of the conversation's own names one, which is how such a watch is told from one on something outside.
    readonly signalPath?: string;
    // The arming turn's profile, snapshotted at arm time: the wake continues that turn rather than starting a new one.
    readonly profile: TurnProfile;
}

// The check of a watch that has none.
export const NOTHING_CHECKED: CheckResult = { exitCode: undefined, output: "" };

// A watch as it is held: with no command, a time the agent set itself, which waits for its deadline and nothing else.
type HeldSpec = Omit<WatcherSpec, "command"> & { readonly command?: string | undefined };

export interface WatcherRecord {
    readonly id: string;
    readonly spec: HeldSpec;
    readonly intervalMs: number;
    readonly armedAt: number;
    readonly deadlineAt: number;
    checks: number;
    last: CheckResult;
    // Checks in a row that could not run for a reason that may pass (CheckResult.mayPass), the last one included.
    unrun: number;
    timer: NodeJS.Timeout | undefined;
    // A record leaves the map the moment it stops checking; this flag only guards the in-flight check.
    cancelled: boolean;
    // The signal file arrived while a check was already running, so the next one goes at once.
    recheck: boolean;
    unsignal: (() => void) | undefined;
}

const elapsed = (record: WatcherRecord): string => briefDuration(Math.round((Date.now() - record.armedAt) / 1000));

// A broken check's reason leads, and a fetching check's words are wrapped as outside content.
const checkSays = (check: CheckResult, outside: string | undefined): string => {
    const said = outside === undefined || check.output === "" ? check.output : wrapOutsideContent(check.output, { source: outside });
    return check.broken === undefined ? said : [`The check cannot run: ${check.broken}.`, said].filter((part) => part !== "").join("\n");
};

// Composed through the contract, never spelled here: the same wording is what three readers turn back into the notice
// row a person sees, so a wake worded locally would reach the model fine and reach the reader as their own typing.
export const report = (record: WatcherRecord, outcome: WatchOutcome): string =>
    outcome === "due" || record.spec.command === undefined
        ? timeUpPrompt({ note: record.spec.note, elapsed: elapsed(record), assistant: isHomeConversationId(record.spec.conversationId) })
        : watchWakePrompt({
              outcome,
              id: record.id,
              note: record.spec.note,
              elapsed: elapsed(record),
              command: record.spec.command,
              exitCode: record.last.exitCode,
              output: checkSays(record.last, record.spec.outside),
          });

// The id a firing's wake is said under, the same on the daemon that fired it and on one that restored the firing from
// the journal: a daemon that dies after the wake landed but before its entry dropped delivers it again at boot, and
// admission meets the second delivery with the first one's receipt. The arm time is in it because a watch's id is short
// and minted afresh by every daemon, so a later watch can carry an earlier one's.
export const wakeIdOf = (record: WatcherRecord, outcome: WatchOutcome): string => `${record.id}-${record.armedAt}-${outcome}`;

export const entryOf = (record: WatcherRecord): JournalledWatch => ({
    id: record.id,
    conversationId: record.spec.conversationId,
    ...(record.spec.command === undefined ? {} : { command: record.spec.command }),
    note: record.spec.note,
    intervalMs: record.intervalMs,
    armedAt: record.armedAt,
    deadlineAt: record.deadlineAt,
    cwd: record.spec.cwd,
    ...(record.spec.placement === undefined ? {} : { placement: record.spec.placement }),
    ...(record.spec.outside === undefined ? {} : { outside: record.spec.outside }),
    ...(record.spec.signalPath === undefined ? {} : { signalPath: record.spec.signalPath }),
    // Names, never values: the environment's shape restores, its substance is asked of the capability store again.
    envKeys: Object.keys(record.spec.env),
    turn: record.spec.profile,
});

// Every check, a CI delivery's recheck included, is its conversation's work (CheckOptions.owner).
export const checkOptions = (spec: HeldSpec): CheckOptions => ({
    cwd: spec.cwd,
    env: spec.env,
    owner: spec.conversationId,
    ...(spec.placement === undefined ? {} : { placement: spec.placement }),
    // The signal of a job's watch is its status file, which stands in the job's dir (background-adoption.ts).
    ...(spec.signalPath === undefined ? {} : { job: dirname(spec.signalPath) }),
});

// How many checks in a row may fail to run before the watch counts as one that never will.
const MAX_UNRUN = 5;

// How many in a row have not run, once `check` is counted.
export const unrunAfter = (before: number, check: CheckResult): number => (check.mayPass === true ? before + 1 : 0);

// Undefined keeps waiting. A check that could not run for a reason that may pass is waited out for a few more tries, but
// not past the deadline: a watch disarmed by one failed mount never sees what it was armed for.
export const verdictOf = ({ last: check, unrun }: Pick<WatcherRecord, "last" | "unrun">, deadlineAt: number): Exclude<WatchOutcome, "due"> | undefined => {
    if (check.broken !== undefined) {
        return check.mayPass === true && unrun < MAX_UNRUN && Date.now() < deadlineAt ? undefined : "broken";
    }
    if (check.exitCode === 0) {
        return "met";
    }
    return Date.now() >= deadlineAt ? "timeout" : undefined;
};

// Absent stays absent: spreading `account: undefined` would name an account rather than leave it unset.
export const specOf = (entry: JournalledWatch, env: Record<string, string>): HeldSpec => ({
    conversationId: entry.conversationId,
    ...(entry.command === undefined ? {} : { command: entry.command }),
    note: entry.note,
    cwd: entry.cwd,
    // Fresh store values narrowed to the arming keys, so withholding and rotation apply.
    env: Object.fromEntries(entry.envKeys.filter((key) => env[key] !== undefined).map((key) => [key, env[key] as string])),
    ...(entry.placement === undefined ? {} : { placement: entry.placement }),
    ...(entry.outside === undefined ? {} : { outside: entry.outside }),
    ...(entry.signalPath === undefined ? {} : { signalPath: entry.signalPath }),
    profile: profileOf(entry.turn),
});

export const checkOf = (check: NonNullable<JournalledWatch["firing"]>["check"]): CheckResult => ({
    exitCode: check.exitCode,
    output: check.output,
    ...(check.broken === undefined ? {} : { broken: check.broken }),
});
