import { z } from "zod";

/* WHERE A TURN'S TIME WENT (2026-12-14). Turns had begun to take an hour, and nothing said whether the hour was the model
   thinking, builds held for memory, children waited on, a person not yet answering, or the sandbox's own work around each
   call. Measured that day: four Opus subagents on the Android app each spent 61-97% of their wall time with no tool
   running, and shinobi-society's builders 42-75% waiting on background builds that the memory gate held for 204 minutes
   in two hours. This splits one turn's wall time into those parts, so the person reading its receipt, `agents show` and
   the spend ledger can tell which of them they are short of.

   The parts add up to the wall time. A moment when several of the turn's own calls run at once is filed under the one
   that holds the turn most (a person before a command before a delegation before any other tool); a moment when none
   runs is the model's. Measured only from the outside: a part the daemon cannot see on its own (memory waits, the
   provider's backoff, the sandbox's hooks) is carved out of the part it happened inside, never added beside it. */

export const TURN_TIME_PARTS = ["model", "provider", "commands", "memory", "delegated", "person", "tools", "sandbox"] as const;
export type TurnTimePart = (typeof TURN_TIME_PARTS)[number];

const ms = (what: string) => z.number().int().nonnegative().optional().describe(what);

export const TurnTimePartsSchema = z.object({
    model: ms("The model reading, thinking and writing: no call of the turn's own was running."),
    provider: ms("Waiting out the provider's errors (overloaded, rate limited) before asking again."),
    commands: ms("Shell commands running: builds, tests, scripts."),
    memory: ms("Heavy commands held before they started because the sandbox or its machine was short of memory."),
    delegated: ms("Waiting on subagents and background commands."),
    person: ms("Waiting on a person: a question, a plan, a hand-off."),
    tools: ms("Every other tool: files, search, browsers, the owner's computers."),
    sandbox: ms("The sandbox's own work: preparing the turn before its first request, and its hooks around each call."),
});
export type TurnTimeParts = z.infer<typeof TurnTimePartsSchema>;

export const TurnTimeSchema = z.object({
    wallMs: z.number().int().nonnegative().describe("From the turn's start to its end, in milliseconds."),
    parts: TurnTimePartsSchema.describe("The wall time split by what held the turn, in milliseconds; a part that took none is left out."),
    slowest: z
        .array(z.object({ name: z.string(), target: z.string().optional(), ms: z.number().int().nonnegative() }))
        .max(3)
        .optional()
        .describe("The turn's longest calls, longest first."),
});
export type TurnTime = z.infer<typeof TurnTimeSchema>;

/** One call of the turn's own agent, as a transcript card or a live frame names it. */
export interface TimedCall {
    readonly name: string;
    readonly category?: string | undefined;
    readonly target?: string | undefined;
    readonly startedAt: number;
    // Absent on a call whose result never came: it ran until the turn ended.
    readonly endedAt?: number | undefined;
}

export interface TurnTimeInput {
    // When the turn began, its preparation included.
    readonly from: number;
    readonly until: number;
    // When its runtime started; before it, the sandbox was preparing the turn.
    readonly runtimeAt?: number | undefined;
    readonly calls: readonly TimedCall[];
    // What the daemon measured beside the calls, each carved out of the part it happened inside.
    readonly providerWaitMs?: number | undefined;
    readonly memoryWaitMs?: number | undefined;
    // The sandbox's hooks: those around a call (inside its span), and those around the turn (Stop, the prompt), outside any.
    readonly callHooksMs?: number | undefined;
    readonly turnHooksMs?: number | undefined;
}

// The parts a call can hold the turn in, the one that holds it most first: when two calls overlap, the moment is filed
// under the earlier one here (a person before a command before a delegation before any other tool).
const CALL_PARTS = ["person", "commands", "delegated", "tools"] as const;
type CallPart = (typeof CALL_PARTS)[number];

// Which part a call holds the turn in. Names as the runtimes spell them: Claude's own tools, the daemon's MCP servers as
// `mcp__<server>__<tool>`, and a dotted `server.tool` where a runtime joins them that way.
const PERSON = /^(?:AskUserQuestion|ExitPlanMode)$|(?:^|__|\.)ui(?:__|\.)ask(?:_page)?$|(?:__|\.)request_help$/;
// `workflow_status` is the fan-out's status tool by the name it had until 2026-12-19, for the turns recorded before.
const DELEGATED = /^(?:Agent|Task|TaskOutput|BashOutput)$|(?:^|__|\.)subagents(?:__|\.)(?:wait|fanout_status|workflow_status)$/;

export const callPartOf = (call: Pick<TimedCall, "name" | "category">): CallPart => {
    if (PERSON.test(call.name)) {
        return "person";
    }
    if (DELEGATED.test(call.name)) {
        return "delegated";
    }
    return call.category === "execute" ? "commands" : "tools";
};

const SLOWEST = 3;
const TARGET_CHARS = 80;

// Moves up to `amount` out of `from`, in the order given, into `into`; answers what it moved.
const carve = (parts: Record<TurnTimePart, number>, amount: number, from: readonly TurnTimePart[], into: TurnTimePart): number => {
    let left = Math.max(0, amount);
    for (const part of from) {
        const taken = Math.min(left, parts[part]);
        parts[part] -= taken;
        parts[into] += taken;
        left -= taken;
    }
    return Math.max(0, amount) - left;
};

// Splits `amount` out of the named parts in proportion to their sizes, into `into`.
const carveShared = (parts: Record<TurnTimePart, number>, amount: number, from: readonly TurnTimePart[], into: TurnTimePart): void => {
    const pool = from.reduce((sum, part) => sum + parts[part], 0);
    const taking = Math.min(Math.max(0, amount), pool);
    if (taking <= 0) {
        return;
    }
    let moved = 0;
    from.forEach((part, index) => {
        const share = index === from.length - 1 ? taking - moved : Math.floor((taking * parts[part]) / pool);
        const taken = Math.min(share, parts[part]);
        parts[part] -= taken;
        parts[into] += taken;
        moved += taken;
    });
};

/** The turn's wall time split by what held it (see above). Pure: the daemon feeds it a live turn, a reader a transcript. */
export const turnTimeOf = (input: TurnTimeInput): TurnTime => {
    const from = Math.min(input.from, input.until);
    const until = input.until;
    const start = Math.min(Math.max(input.runtimeAt ?? from, from), until);
    const parts = { model: 0, provider: 0, commands: 0, memory: 0, delegated: 0, person: 0, tools: 0, sandbox: start - from } satisfies Record<TurnTimePart, number>;
    // Every call clipped to the turn's run, as edges swept in time order.
    const edges: { readonly at: number; readonly open: boolean; readonly part: CallPart }[] = [];
    for (const call of input.calls) {
        const begin = Math.max(call.startedAt, start);
        const end = Math.min(call.endedAt ?? until, until);
        if (end > begin) {
            const part = callPartOf(call);
            edges.push({ at: begin, open: true, part }, { at: end, open: false, part });
        }
    }
    edges.sort((a, b) => a.at - b.at || Number(a.open) - Number(b.open));
    const running = { person: 0, commands: 0, delegated: 0, tools: 0 } satisfies Record<CallPart, number>;
    let at = start;
    const holding = (): CallPart | undefined => CALL_PARTS.find((part) => running[part] > 0);
    for (const edge of edges) {
        if (edge.at > at) {
            parts[holding() ?? "model"] += edge.at - at;
            at = edge.at;
        }
        running[edge.part] += edge.open ? 1 : -1;
    }
    parts.model += until - at;
    // The model's share holds what the daemon saw happen while no call ran: backoff, then the turn's own hooks.
    carve(parts, input.providerWaitMs ?? 0, ["model"], "provider");
    carve(parts, input.turnHooksMs ?? 0, ["model"], "sandbox");
    // A held command is a command (or a background one being waited on) that had not started yet.
    carve(parts, input.memoryWaitMs ?? 0, ["commands", "delegated"], "memory");
    carveShared(parts, input.callHooksMs ?? 0, ["commands", "tools", "delegated"], "sandbox");
    const kept: TurnTimeParts = {};
    for (const part of TURN_TIME_PARTS) {
        if (parts[part] > 0) {
            kept[part] = Math.round(parts[part]);
        }
    }
    const time: TurnTime = { wallMs: Math.round(until - from), parts: kept };
    const slowest = slowestOf(input.calls, until);
    if (slowest.length > 0) {
        time.slowest = slowest;
    }
    return time;
};

// The turn's longest calls, longest first, each with what it was aimed at cut to one short line.
const slowestOf = (calls: readonly TimedCall[], until: number): NonNullable<TurnTime["slowest"]> =>
    calls
        .map((call) => ({ call, took: Math.max(0, Math.min(call.endedAt ?? until, until) - call.startedAt) }))
        .filter((entry) => entry.took > 0)
        .sort((a, b) => b.took - a.took)
        .slice(0, SLOWEST)
        .map(({ call, took }) => {
            const entry: NonNullable<TurnTime["slowest"]>[number] = { name: call.name, ms: Math.round(took) };
            if (call.target !== undefined && call.target !== "") {
                entry.target = call.target.replace(/\s+/g, " ").slice(0, TARGET_CHARS);
            }
            return entry;
        });

// How each part is said in one line, in the sandbox's own English (a reader in another language words them itself).
const PART_WORDS = {
    model: "model",
    provider: "provider retries",
    commands: "commands",
    memory: "waiting for memory",
    delegated: "waiting on subagents",
    person: "waiting on you",
    tools: "tools",
    sandbox: "sandbox",
} as const satisfies Record<TurnTimePart, string>;

/** A duration as a person says it: 40s, 12m, 1h 5m. */
export const spokenDuration = (took: number): string => {
    const seconds = Math.round(took / 1000);
    if (seconds < 60) {
        return `${seconds}s`;
    }
    const minutes = Math.round(seconds / 60);
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** The parts that took at least a twentieth of the turn, largest first, as shares of its wall time. */
export const turnTimeShares = (time: Pick<TurnTime, "wallMs" | "parts">, least = 0.05): readonly { readonly part: TurnTimePart; readonly share: number; readonly ms: number }[] =>
    time.wallMs <= 0
        ? []
        : TURN_TIME_PARTS.map((part) => ({ part, ms: time.parts[part] ?? 0, share: (time.parts[part] ?? 0) / time.wallMs }))
              .filter((entry) => entry.share >= least)
              .sort((a, b) => b.ms - a.ms);

/** One line for a turn's time: "Took 24m: model 72%, waiting on subagents 17%, commands 8%". */
export const turnTimeSentence = (time: Pick<TurnTime, "wallMs" | "parts">): string => {
    const shares = turnTimeShares(time);
    const said = shares.map(({ part, share }) => `${PART_WORDS[part]} ${Math.round(share * 100)}%`).join(", ");
    return said === "" ? `Took ${spokenDuration(time.wallMs)}` : `Took ${spokenDuration(time.wallMs)}: ${said}`;
};
