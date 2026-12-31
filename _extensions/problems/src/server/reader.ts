import type { ExtensionCaller, ExtensionHealth, ProblemAttempt, RunSettled } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Finding, FindingAction, FixRequest } from "../wire.js";

/* ONE PLACE PROBLEMS ARE READ FROM: PostHog (posthog/), the checks and feeds of what runs (watches/). Each reads on its
   own clock, keeps its own state and puts its own agents on what it finds; everything after that (the view, the Inbox,
   the badge, the agent's tools) sees one list. Another place to read is another of these, handed to the service. */

/** A press on a finding that no agent answers: marked fixed, put away, brought back. */
export type Press = Exclude<FindingAction, `fix` | `wire`>;

export interface Reader {
    /** What it finds wrong now, each joined with the agent on it, the most pressing first. */
    readonly findings: (roster: readonly AgentSummary[]) => Promise<readonly Finding[]>;
    /** One of them; undefined for another reader's, and for one that is over. */
    readonly finding: (id: string, roster: readonly AgentSummary[]) => Promise<Finding | undefined>;
    /** What an agent put on it is told. */
    readonly brief: (finding: Finding) => Promise<string>;
    readonly fix: (finding: Finding, request: FixRequest, caller: ExtensionCaller | undefined) => Promise<ProblemAttempt>;
    /** Only one of the finding's own `actions`. */
    readonly press: (finding: Finding, press: Press) => Promise<void>;
    /** A round now, answered when it ends. */
    readonly refresh: () => Promise<void>;
    /** Hears every run of this extension's agents end; one that was not on its findings is nothing to it. */
    readonly settled: (run: RunSettled) => Promise<void>;
    readonly start: () => void;
    readonly stop: () => void;
    readonly health: () => ExtensionHealth;
}

/** A press a finding does not take, or its source cannot carry out; said to the reader as it is. */
export class PressRefused extends Error {}

/** A source's own refusal of a write, in its words. */
export class SourceRefused extends Error {
    constructor(
        message: string,
        readonly hint?: string,
    ) {
        super(message);
    }
}
