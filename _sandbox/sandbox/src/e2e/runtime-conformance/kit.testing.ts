import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ScriptedStep } from "@intentic/fake-model";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnHooks, TurnPolicy, TurnSpec, TurnTools } from "../../agent/providers/agent-request.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { EditReviewer } from "../../agent/verification/agent-diagnostics.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { opt } from "../../opt.js";
import type { SecretAccess } from "../../secrets/secret-access.js";

// The vocabulary the runtime conformance suite is written in: what a scenario asks of one turn, what it saw come back,
// and what a runtime's driver must offer to run one. A scenario says everything in these words, never in one runtime's,
// so it is written once and run against every row of the runtime table (runtimes.testing.ts).

// What a scenario changes about a turn. Everything absent is the plain turn: a prompt, the runtime's own defaults.
export interface TurnAsk {
    // The model's replies, in order; the last repeats (fake-model's script machine). A function is handed the turn's working
    // directory first, for a step that must name an absolute path in it.
    readonly script: readonly ScriptedStep[] | ((cwd: string) => readonly ScriptedStep[]);
    readonly spec?: Pick<TurnSpec, "systemPromptMode" | "systemPrompt" | "systemAppend" | "effort">;
    readonly policy?: Pick<TurnPolicy, "allowedTools" | "permissionMode" | "judging" | "rulebook">;
    readonly hooks?: Pick<TurnHooks, "judge"> & { readonly editReviewers?: readonly EditReviewer[] };
    // Stored secrets the turn may resolve by reference and must keep from its model, by name.
    readonly secrets?: Readonly<Record<string, string>>;
    // Remote MCP servers mounted for the turn (TurnTools.remote).
    readonly remote?: readonly AgentTool[];
    // Files laid into the turn's working directory before it starts, by relative path.
    readonly files?: Readonly<Record<string, string>>;
    // Whether the turn carries a steering queue (TurnSpec.steering), so `steer` below can deliver.
    readonly steerable?: boolean;
    // Told of each request this turn's model receives, with the turn's own controls: where a scenario steers or stops.
    readonly onRequest?: (index: number, controls: TurnControls) => void;
    // Told of each frame as it arrives, before the next is read: where a scenario answers a card.
    readonly onFrame?: (event: AgentEvent) => Promise<void>;
    // Run the loop exactly as the daemon composes it (its provider module's decorators included), with its silence window
    // this short: the stall watchdog's case.
    readonly silenceMs?: number;
}

export interface TurnControls {
    // The turn's cancel, as /agent/stop aborts it.
    readonly abort: () => void;
    // A mid-turn message, as /agent/steer pushes it; false once the turn's input has closed.
    readonly steer: (text: string) => boolean;
}

export interface TurnSeen {
    readonly events: readonly AgentEvent[];
    // Every request the turn's model received, in order: what actually reached the wire.
    readonly requests: readonly ResponsesRequest[];
    readonly cwd: string;
    // How long the turn took from its first frame asked for to its stream ending.
    readonly tookMs: number;
}

// The dialect readers over a recorded request, one per wire: where each runtime puts what a scenario asks about.
export interface WireReaders {
    // The whole system text the model reads: the base prompt and whatever the daemon replaced or added.
    readonly system: (request: ResponsesRequest) => string;
    // The reasoning tier the request asks for, in the runtime's own words; undefined where it asks for none.
    readonly effort: (request: ResponsesRequest) => string | undefined;
}

// The names a runtime gives the things scenarios refer to, and how its model is scripted to use them.
export interface RuntimeVocabulary {
    // The tool-list names (TurnPolicy.allowedTools) of its shell and of a read-only tool that is not the shell.
    readonly shellListName: string;
    readonly readListName: string;
    // Whether its model is offered the question tool, read off one request.
    readonly offersQuestions: (request: ResponsesRequest) => boolean;
    // A step that reads a file with its own read tool, not its shell; undefined where it has no such tool.
    readonly readFile?: (path: string) => ScriptedStep;
    // A step that writes a file with its own edit tool, not its shell.
    readonly writeFile: (path: string, content: string) => ScriptedStep;
    // A step that calls one tool of a remote MCP server mounted as `server`.
    readonly callMcp: (server: string, tool: string, args: Readonly<Record<string, string>>) => ScriptedStep;
    // A phrase of the runtime's own base prompt, which a replacement must remove and an append must keep.
    readonly stockPrompt: RegExp;
    // What its provider sends with a 429 for a window spent hours out, in the headers this runtime reads it from, so
    // the recovery scenario's refusal ends the turn rather than waiting out the runtime's own backoff.
    readonly spentWindowHeaders?: (resetSeconds: number) => Readonly<Record<string, string>>;
}

// What this machine must have for a driver or a scenario to run, named for the stand-down title.
export interface MachineNeed {
    readonly met: boolean;
    readonly what: string;
}

// One runtime's way of running a turn here: a real CLI against fake-model, through the daemon's real adapter.
export interface RuntimeDriver {
    // What this machine must have for the driver to run (a CLI on PATH).
    readonly needs: MachineNeed;
    // Boots whatever the runtime shares across turns (OpenCode's server), once; and stops it.
    readonly start?: () => Promise<void>;
    readonly stop?: () => Promise<void>;
    readonly turn: (ask: TurnAsk) => Promise<TurnSeen>;
    readonly wire: WireReaders;
    readonly vocabulary: RuntimeVocabulary;
}

// A runtime the suite cannot drive here, and why; its scenarios are listed as skipped with this reason.
export interface Undriven {
    readonly undriven: string;
}

// One row of the runtime table: what the runtime claims, how it is driven, and the claims it is known to break.
export interface RuntimeRow {
    readonly capabilities: AgentCapabilities;
    readonly driver: RuntimeDriver | Undriven;
    // Scenario → one line saying what is wrong. Each runs as an expected failure, and fails once the runtime is fixed.
    readonly mismatches?: Readonly<Partial<Record<ScenarioId, string>>>;
}

// A capability axis, or an invariant every runtime owes whatever it declares.
export type ScenarioId = keyof AgentCapabilities | "plainTurn" | "usage" | "interrupt" | "stall";

// One check, written once: what it expects of a runtime given its record, or why it does not apply to that record.
export interface Scenario {
    // The expectation in words, derived from the record: the test's title.
    readonly claim: (capabilities: AgentCapabilities) => string;
    // Why this record leaves nothing to check at the runtime (the daemon refuses such a turn before it starts, say);
    // undefined where it applies.
    readonly inapplicable?: (capabilities: AgentCapabilities) => string | undefined;
    readonly run: (driver: RuntimeDriver, capabilities: AgentCapabilities) => Promise<void>;
}

// An axis no scenario checks yet, and why: listed as skipped with the reason, so the gap is visible in every run.
export interface Uncovered {
    readonly uncovered: string;
}

// Every axis of the record, by name: a scenario, or the reason none checks it.
export type AxisTable = { readonly [A in keyof AgentCapabilities]: Scenario | Uncovered };

// The ask's script with the turn's working directory filled in.
export const scriptFor = ({ script }: Pick<TurnAsk, "script">, cwd: string): readonly ScriptedStep[] => ("map" in script ? script : script(cwd));

// The fleet every driver's turns belong to, and where they park their cards, so a scenario answers one the same way
// whichever runtime raised it.
export const conformanceFleet = memoryFleet().conversations;
export const conformanceCards = parkedCards(conformanceFleet);

// Each turn's own word, carried in its prompt: how a model shared by many turns tells their requests apart.
let turns = 0;
export const turnMarker = (): string => {
    turns += 1;
    return `CONFORMANCE-TURN-${String(turns)}-${String(process.pid)}`;
};

export const promptOf = (marker: string): string => `${marker}: do the thing`;

// A fresh working directory with the ask's files laid into it.
export const turnDirectory = async (files: Readonly<Record<string, string>> = {}): Promise<string> => {
    const cwd = await mkdtemp(join(tmpdir(), "runtime-conformance-"));
    for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), content);
    }
    return cwd;
};

// A secret store holding exactly these values, every release allowed: what the turn's seam reads.
const storedSecrets = (stored: Readonly<Record<string, string>>): SecretAccess => ({
    list: async () => Object.entries(stored).map(([name, value]) => ({ name, value, source: "sandbox" as const })),
    used: () => {},
    release: async () => ({ ok: true }),
});

// The tools group every runtime reads alike: the secret seam over the ask's stored values, and its remote servers.
export const turnTools = (ask: Pick<TurnAsk, "secrets" | "remote">): Pick<TurnTools, "secrets" | "remote"> => ({
    ...opt("secrets", ask.secrets === undefined ? undefined : storedSecrets(ask.secrets)),
    ...opt("remote", ask.remote),
});

type Frame<K extends AgentEvent["kind"]> = Extract<AgentEvent, { kind: K }>;

export const framesOf = <K extends AgentEvent["kind"]>(events: readonly AgentEvent[], kind: K): readonly Frame<K>[] =>
    events.filter((event): event is Frame<K> => event.kind === kind);

export const proseIn = (events: readonly AgentEvent[]): string =>
    framesOf(events, "delta")
        .map((event) => event.text)
        .join("");

// Failures, less the advisories a loop carries on past (Codex's `codex-advisory`).
export const errorsIn = (events: readonly AgentEvent[]): readonly string[] =>
    framesOf(events, "error")
        .filter((event) => event.code !== "codex-advisory")
        .map((event) => event.message);

// Everything the model was sent across the turn, as one text: where a value that must not reach it would show.
export const wireText = (requests: readonly ResponsesRequest[]): string => requests.map((request) => JSON.stringify(request)).join("\n");

// How many requests carry the text anywhere: a message the model was told once is in every later request's history.
export const requestsCarrying = (requests: readonly ResponsesRequest[], text: string): number =>
    requests.filter((request) => JSON.stringify(request).includes(text)).length;
