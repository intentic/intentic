import type { ExtensionCaller, ExtensionHealth, ProblemAttempt, RunSettled } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Finding, FixRequest, Snapshot } from "../wire.js";
import type { PostHogReader } from "./posthog/reader.js";
import type { Press, Reader } from "./reader.js";
import type { WatchReader } from "./watches/reader.js";

/* THE BACKEND'S ONE SERVICE, which the view's routes and the agent's tools call: every reader's findings as one list, and
   each press handed to the reader whose finding it is. */

export interface ServiceDeps {
    readonly postHog: PostHogReader;
    readonly watches: WatchReader;
    readonly roster: () => Promise<readonly AgentSummary[]>;
}

/** One finding, and what can be done about it. */
export interface Held {
    readonly finding: Finding;
    /** What an agent put on it is told. */
    readonly brief: () => Promise<string>;
    readonly fix: (request: FixRequest, caller: ExtensionCaller | undefined) => Promise<ProblemAttempt>;
    readonly press: (press: Press) => Promise<void>;
}

export interface Service {
    readonly snapshot: () => Promise<Snapshot>;
    /** One finding by id; undefined once it is over. */
    readonly held: (id: string) => Promise<Held | undefined>;
    /** A round of every reader now, answered when they end. */
    readonly refresh: () => Promise<void>;
    readonly wire: PostHogReader["wire"];
    readonly settled: (run: RunSettled) => Promise<void>;
    readonly start: () => void;
    readonly stop: () => void;
    readonly health: () => ExtensionHealth;
}

// The worst any reader says of itself, with what each has to say.
const HEALTH_ORDER = [`degraded`, `starting`, `ok`] as const;
const worstOf = (healths: readonly ExtensionHealth[]): ExtensionHealth => {
    const state = HEALTH_ORDER.find((each) => healths.some((health) => health.state === each)) ?? `ok`;
    const details = healths.flatMap((health) => (health.state === state && health.detail !== undefined ? [health.detail] : []));
    return details.length === 0 ? { state } : { state, detail: details.join(`; `) };
};

// The worst first whoever found it, each reader's own order kept within.
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;
const worstFirst = (findings: readonly Finding[]): Finding[] => findings.toSorted((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]);

export const createService = ({ postHog, watches, roster }: ServiceDeps): Service => {
    const readers: readonly Reader[] = [watches, postHog];
    const everyReader = (work: (reader: Reader) => Promise<void>): Promise<void[]> => Promise.all(readers.map(work));
    return {
        snapshot: async () => {
            const agents = await roster();
            const [connections, watched, ...findings] = await Promise.all([postHog.connections(), watches.watches(), ...readers.map((reader) => reader.findings(agents))]);
            return { connections: [...connections], watches: [...watched], findings: worstFirst(findings.flat()) };
        },
        held: async (id) => {
            const agents = await roster();
            for (const reader of readers) {
                const finding = await reader.finding(id, agents);
                if (finding !== undefined) {
                    return {
                        finding,
                        brief: () => reader.brief(finding),
                        fix: (request, caller) => reader.fix(finding, request, caller),
                        press: (press) => reader.press(finding, press),
                    };
                }
            }
            return undefined;
        },
        refresh: async () => {
            await everyReader((reader) => reader.refresh());
        },
        wire: postHog.wire,
        settled: async (run) => {
            await everyReader((reader) => reader.settled(run));
        },
        start: () => {
            for (const reader of readers) {
                reader.start();
            }
        },
        stop: () => {
            for (const reader of readers) {
                reader.stop();
            }
        },
        health: () => worstOf(readers.map((reader) => reader.health())),
    };
};
