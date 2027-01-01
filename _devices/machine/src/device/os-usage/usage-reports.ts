import { existsSync } from "node:fs";
import { errorMessage } from "@intentic/base/errors";
import type { Log } from "@intentic/local-agent";
import { hostOsUsageUrl } from "@intentic/sandbox-contract/protocol/doors/host-protocol";
import { INTENTIC_OS_RELEASE_PATH } from "@intentic/sandbox-contract/schemas/intentic-os";
import {
    icOsTelemetryArgs,
    INTENTIC_OS_USAGE_MOST_STEPS,
    type IntenticOsUsage,
    type IntenticOsUsageAsk,
    IntenticOsUsageSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import {
    OS_USAGE_LOOKBACK_MS,
    OS_USAGE_STEP_MS,
    type OsUsageReport,
    OsUsageHeldSchema,
    OsUsageReportSchema,
    OsUsageTakenSchema,
} from "@intentic/sandbox-contract/schemas/os-usage-report";
import { type FetchImpl, resolveDaemonBase } from "../../daemon-base.js";
import type { HostLink } from "../config.js";
import { answerOf, icOs, OS_DEPS } from "../tools/os/verb.js";

/* WHAT USED THIS COMPUTER, HANDED TO ITS SANDBOX (2026-12-28), so an agent there can answer what drained the battery last
   night when this computer is off by then. On Intentic OS alone, and only while the computer's own setting `telemetry` is
   `send`: with `local`, the default, or `off`, no sandbox is even asked, and nothing leaves here.

   A round asks the sandbox how far it has the figures, reads what came since from the system in steps of five minutes, and
   posts it on the link's own token, as the socket and an uninstall's last word are (uninstall/leaving.ts): every linked
   computer has one, where a file sync pairing is there only with file sync. The sandbox alone keeps how far it is, so
   nothing is stored here and nothing is sent twice. What the sandboxes here are called is never asked of the system, and
   the browser's account of its pages is not passed on (OsUsageReportSchema). */

// Once the agent has settled and its links are up.
const FIRST_MS = 2 * 60_000;
const EVERY_MS = 15 * 60_000;
// Between two asks while a sandbox is behind, after a night offline or for the first time.
const BEHIND_MS = 60_000;
// Where there is nothing to send or nobody to send it to: another setting, a system or an ic without the figures.
const SELDOM_MS = 60 * 60_000;
// A sandbox whose daemon does not know the route learns it only from an update.
const UNKNOWN_MS = 24 * 60 * 60_000;
// The system reads its counters every few seconds, so the newest minute may still be missing something.
const SETTLED_MS = 60_000;

const READ_DEADLINE_MS = 60_000;
const SEND_TIMEOUT_MS = 20_000;

export interface UsageReportsDeps {
    /** The links that hold their socket now: a sandbox that is not there is not asked. */
    readonly links: () => readonly Pick<HostLink, "sandboxUrl" | "token">[];
    /** `ic os telemetry show`; throws where this computer has no such figures. */
    readonly read: (ask: IntenticOsUsageAsk) => Promise<IntenticOsUsage>;
    readonly fetch: FetchImpl;
    readonly now: () => number;
    readonly log: Log;
}

// What this process knows of one sandbox.
interface Destination {
    // How far it has the figures; missing until it was asked, and after anything went wrong.
    until?: number | undefined;
    // Not asked again before this moment.
    restsUntil: number;
    failing: boolean;
    told: boolean;
}

// A sandbox that answered no: whether it will ever, by its status.
class Refused extends Error {
    constructor(readonly status: number) {
        super(`it answered ${status}`);
    }
}

type Link = Pick<HostLink, "sandboxUrl" | "token">;

const floorStep = (at: number): number => Math.floor(at / OS_USAGE_STEP_MS) * OS_USAGE_STEP_MS;
const ceilStep = (at: number): number => Math.ceil(at / OS_USAGE_STEP_MS) * OS_USAGE_STEP_MS;

/** One round after another; each answers how long until the next. */
export const usageRounds = (deps: UsageReportsDeps): (() => Promise<number>) => {
    const destinations = new Map<string, Destination>();
    // Asks in a row that the system had no answer to.
    let unreadable = 0;
    let unreadableSaid = false;

    const destinationOf = (link: Link): Destination => {
        const known = destinations.get(link.sandboxUrl);
        if (known !== undefined) {
            return known;
        }
        const fresh: Destination = { restsUntil: 0, failing: false, told: false };
        destinations.set(link.sandboxUrl, fresh);
        return fresh;
    };

    const call = async (link: Link, init: RequestInit, resolvedBase?: string): Promise<unknown> => {
        const base = resolvedBase ?? (await resolveDaemonBase(link.sandboxUrl, link.token, deps.fetch)).base;
        const response = await deps.fetch(hostOsUsageUrl(base), {
            ...init,
            headers: { authorization: `Bearer ${link.token}`, "content-type": "application/json" },
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        if (!response.ok) {
            throw new Refused(response.status);
        }
        return await response.json();
    };

    // The system's figures, or undefined where it has none to give. Said once in this process: on an ic or a system from
    // before them that is how it stays, and the next ask is a while away.
    const readOrNot = async (
        ask: IntenticOsUsageAsk,
        roundReads: Map<string, IntenticOsUsage | undefined>,
    ): Promise<IntenticOsUsage | undefined> => {
        const key = `${ask.since}:${ask.until ?? ""}:${ask.steps ?? ""}`;
        if (roundReads.has(key)) {
            return roundReads.get(key);
        }
        try {
            const usage = await deps.read(ask);
            unreadable = 0;
            roundReads.set(key, usage);
            return usage;
        } catch (error) {
            unreadable += 1;
            if (!unreadableSaid) {
                unreadableSaid = true;
                deps.log(
                    `what uses this computer could not be read, so no sandbox gets it (${errorMessage(error).split("\n")[0]}); asking again now and then.`,
                );
            }
            roundReads.set(key, undefined);
            return undefined;
        }
    };

    // One ask's worth for one sandbox; whether there is more to catch up on, or that nothing leaves this computer.
    const handOver = async (
        link: Link,
        destination: Destination,
        roundReads: Map<string, IntenticOsUsage | undefined>,
    ): Promise<"behind" | "done" | "stays"> => {
        const newest = floorStep(deps.now() - SETTLED_MS);
        const oldest = ceilStep(deps.now() - OS_USAGE_LOOKBACK_MS);
        let base: string | undefined;
        if (destination.until === undefined) {
            base = (await resolveDaemonBase(link.sandboxUrl, link.token, deps.fetch)).base;
            destination.until = OsUsageHeldSchema.parse(await call(link, { method: "GET" }, base)).until ?? oldest;
        }
        const since = Math.max(oldest, ceilStep(destination.until));
        const steps = Math.min(INTENTIC_OS_USAGE_MOST_STEPS, (newest - since) / OS_USAGE_STEP_MS);
        if (steps < 1) {
            return "done";
        }
        const until = since + steps * OS_USAGE_STEP_MS;
        const usage = await readOrNot({ since, until, steps }, roundReads);
        const report = OsUsageReportSchema.safeParse(usage);
        if (!report.success) {
            return "stays";
        }
        // The time the computer was off is no news; asleep is.
        const counted = report.data.steps.filter((step) => step.at >= since && (step.seconds > 0 || step.asleepSeconds > 0));
        destination.until = counted.length === 0 ? until : await post(link, destination, { ...report.data, steps: counted }, until, base);
        return destination.until === until && until < newest ? "behind" : "done";
    };

    // How far to go on from: the end of what was asked once it is taken, else where the sandbox says it is.
    const post = async (
        link: Link,
        destination: Destination,
        report: OsUsageReport,
        until: number,
        resolvedBase?: string,
    ): Promise<number | undefined> => {
        const taken = OsUsageTakenSchema.parse(await call(link, { method: "POST", body: JSON.stringify(report) }, resolvedBase));
        if (!destination.told) {
            destination.told = true;
            deps.log(`${link.sandboxUrl}: gets what uses this computer, since its setting \`telemetry\` is \`send\`.`);
        }
        return taken.taken ? until : taken.until;
    };

    const failed = (link: Link, destination: Destination, error: unknown): void => {
        // Asked again how far it is: what it took before the answer was lost is not sent twice.
        destination.until = undefined;
        if (error instanceof Refused && error.status < 500) {
            destination.restsUntil = deps.now() + (error.status === 404 ? UNKNOWN_MS : SELDOM_MS);
        }
        // An older daemon without the route is no fault to report.
        if (!destination.failing && !(error instanceof Refused && error.status === 404)) {
            deps.log(`${link.sandboxUrl}: did not take what uses this computer (${errorMessage(error)}); trying again quietly.`);
        }
        destination.failing = true;
    };

    return async () => {
        const links = deps.links().filter((link) => destinationOf(link).restsUntil <= deps.now());
        if (links.length === 0) {
            return EVERY_MS;
        }
        // Share identical `ic os telemetry show` window reads across all sandboxes in this round.
        const roundReads = new Map<string, IntenticOsUsage | undefined>();
        // Before a sandbox is asked anything, whether anything may leave.
        if (links.some((link) => destinationOf(link).until === undefined)) {
            const newest = floorStep(deps.now() - SETTLED_MS);
            const usage = await readOrNot({ since: newest - OS_USAGE_STEP_MS, until: newest, steps: 1 }, roundReads);
            if (usage?.telemetry !== "send") {
                return unreadable === 1 ? EVERY_MS : SELDOM_MS;
            }
        }
        let next = EVERY_MS;
        for (const link of links) {
            const destination = destinationOf(link);
            try {
                // one sandbox at a time, as every round of this agent
                const outcome = await handOver(link, destination, roundReads);
                destination.failing = false;
                if (outcome === "stays") {
                    // What a sandbox has is asked again when something may leave again.
                    for (const each of destinations.values()) {
                        each.until = undefined;
                    }
                    return unreadable === 1 ? EVERY_MS : SELDOM_MS;
                }
                if (outcome === "behind") {
                    next = BEHIND_MS;
                }
            } catch (error) {
                failed(link, destination, error);
            }
        }
        return next;
    };
};

const readUsage = async (ask: IntenticOsUsageAsk): Promise<IntenticOsUsage> => {
    const args = icOsTelemetryArgs(ask);
    const run = await icOs(OS_DEPS, { args, deadlineMs: READ_DEADLINE_MS, failed: "`ic os telemetry show` failed." });
    return answerOf(run.output, IntenticOsUsageSchema, args.slice(0, 3).join(" "));
};

export interface UsageReports {
    readonly stop: () => void;
}

/** The rounds, for as long as the agent runs; undefined where there is no Intentic OS to ask. */
export const startUsageReports = (
    log: Log,
    links: UsageReportsDeps["links"],
    {
        release = INTENTIC_OS_RELEASE_PATH,
        firstMs = FIRST_MS,
        deps = { read: readUsage, fetch, now: Date.now },
    }: { readonly release?: string; readonly firstMs?: number; readonly deps?: Pick<UsageReportsDeps, "read" | "fetch" | "now"> } = {},
): UsageReports | undefined => {
    if (!existsSync(release)) {
        return undefined;
    }
    const round = usageRounds({ ...deps, links, log });
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const after = (ms: number): void => {
        // allow(product-polling): figures handed over every quarter of an hour; the system pushes none, and a sandbox
        // that asked for them would find the computer off
        timer = setTimeout(() => void turn(), ms);
        // Never what keeps the agent running.
        timer.unref();
    };
    const turn = async (): Promise<void> => {
        // a round answers its own failures; one it did not foresee waits for the next as well
        const next = await round().catch(() => EVERY_MS);
        if (!stopped) {
            after(next);
        }
    };
    after(firstMs);
    return {
        stop: () => {
            stopped = true;
            clearTimeout(timer);
        },
    };
};
