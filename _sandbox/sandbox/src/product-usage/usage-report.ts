import type { IngressInput, SandboxUsage } from "@intentic/api-contract/ingress";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { Logger } from "pino";
import { extensionInventory } from "../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../composition.js";
import { readSkillLoadsOn } from "../store/skills/skill-uses.js";
import { reportToPlatform } from "../system/platform-client.js";
import { version } from "../version.js";
import { extensionIdOf } from "@intentic/extension-manifest";
import { CONFIGURATION_REPORTED, reportConfiguration, takeConfiguration } from "./configuration-report.js";
import { firstPartyCatalog } from "./first-party.js";
import { summarizeDay } from "./usage-summary.js";
import { markTallyThrough, readUsageTally, TALLY_KEEP_DAYS } from "./usage-tally.js";

/* THE DAILY USAGE SUMMARY, SENT (2026-12-15). Once a day the sandbox tells the platform it is registered with what was
   used the UTC day before, in the counts usage-summary.ts makes, over the connect token it announces with
   (`POST /sandbox/usage`); the platform forwards it to its product analytics (api usage/). It is the one way the team
   sees what agents and the daemon use, which the browser's analytics never see.

   NOTHING IS SENT, AND NOTHING IS KEPT TO SEND LATER, while the owner has `productAnalytics` off: every pass that finds
   it off, and every save that switches it off, marks the days up to and including today dealt with, so a day the switch
   was seen off on is never sent, even once it is back on. A sandbox registered with no platform sends nothing either.
   The first pass sends nothing. A sandbox new today is counted from today on, so its first day is sent once that day is
   over (2026-12-25; until then every first day was lost, the only one many sandboxes have). One with turns from before,
   updated from a release that counted nothing, has only part of today, so its first summary is of tomorrow.

   A pass rides every announce the platform accepts (the registration at boot and the hourly heartbeat, announce.ts), so
   it adds no timer of its own and runs only while the platform hears this sandbox. It sends each finished day not yet
   dealt with, up to a week back (a sandbox that slept sends what it missed). A day on which nothing was done sends
   nothing. The platform refusing a day (a platform from before the route answers 404) drops it; one that cannot be
   reached, or answers 429 or 5xx, is asked again at the next pass. */

const DAY_MS = 24 * 3_600_000;

export type Delivery = "sent" | "dropped" | "retry";

export interface UsageReportDeps {
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    // The owner's `productAnalytics` setting, read fresh at every pass.
    readonly allowed: () => Promise<boolean>;
    // Whether this sandbox is registered with its platform now (the announcer's verdict).
    readonly registered: () => boolean;
    // Whether this sandbox ran no turn before `day`: asked once, at its first pass.
    readonly isNew: (day: string) => Promise<boolean>;
    readonly assemble: (day: string) => Promise<SandboxUsage | undefined>;
    readonly deliver: (summary: SandboxUsage) => Promise<Delivery>;
    readonly now?: () => number;
}

// The days after `through` up to yesterday, oldest first, no further back than the tally keeps.
const daysToSend = (through: string, now: number): string[] => {
    const days: string[] = [];
    for (let back = TALLY_KEEP_DAYS - 1; back >= 1; back -= 1) {
        const day = utcDayOf(now - back * DAY_MS);
        if (day > through) {
            days.push(day);
        }
    }
    return days;
};

/** One pass: what it sent, by day, and what it only marked dealt with. */
export const reportUsage = async (deps: UsageReportDeps): Promise<{ readonly sent: readonly string[] }> => {
    const now = (deps.now ?? Date.now)();
    const today = utcDayOf(now);
    const { through } = await readUsageTally(deps.historyRoot);
    if (!(await deps.allowed())) {
        await markTallyThrough(deps.historyRoot, today, now);
        return { sent: [] };
    }
    if (through === undefined) {
        await markTallyThrough(deps.historyRoot, (await deps.isNew(today)) ? utcDayOf(now - DAY_MS) : today, now);
        return { sent: [] };
    }
    if (!deps.registered()) {
        return { sent: [] };
    }
    const sent: string[] = [];
    for (const day of daysToSend(through, now)) {
        const summary = await deps.assemble(day);
        const delivery = summary === undefined ? "dropped" : await deps.deliver(summary);
        if (delivery === "retry") {
            break;
        }
        if (delivery === "sent") {
            sent.push(day);
        }
        await markTallyThrough(deps.historyRoot, day, now);
    }
    return { sent };
};

/** One day's records, read where the sandbox keeps them, made into its summary. */
const assembleDay = async (
    services: Pick<Services, "config" | "workspace" | "files" | "git" | "capabilities" | "usage" | "approvals" | "automations">,
    day: string,
    now: number = Date.now(),
): Promise<SandboxUsage | undefined> => {
    const historyRoot = services.config.historyRoot;
    const [tally, turns, skillLoads, queue, automations, capabilities, inventory] = await Promise.all([
        readUsageTally(historyRoot),
        services.usage.turns({ from: day, to: day }),
        readSkillLoadsOn(historyRoot, day),
        services.approvals.list(),
        services.automations.list(),
        services.capabilities.list(),
        extensionInventory(services),
    ]);
    const firstParty = await firstPartyCatalog(services, inventory.extensions, capabilities);
    return summarizeDay({
        day,
        version,
        tally: tally.days[day] ?? { counts: {}, extensionCalls: {} },
        turns,
        skillLoads,
        approvals: queue.approvals,
        automations,
        capabilities,
        extensions: inventory.extensions.map((extension) => ({ identity: extensionIdOf(extension.manifest), enabled: extension.enabled })),
        firstParty,
        now,
    });
};

// The platform's answer as the pass reads it: taken, refused for good (so the day goes), or to be asked again.
const deliveryOf = (status: number): Delivery => {
    if (status >= 200 && status < 300) {
        return "sent";
    }
    return status === 429 || status >= 500 ? "retry" : "dropped";
};

/** Starts the passes for this sandbox, its usage and its setup (configuration-report.ts); answers the stop. */
export const startUsageReports = (services: Services): (() => void) => {
    const { config, logger } = services;
    const { historyRoot } = config;
    const allowed = async (): Promise<boolean> => (await services.sandboxSettings.get()).productAnalytics;
    const report = async <K extends "sandboxUsage" | "sandboxConfiguration">(route: K, input: IngressInput<K>): Promise<Delivery> => {
        const answer = await reportToPlatform(config, route, input);
        return "error" in answer ? "retry" : deliveryOf(answer.status);
    };
    // One pass at a time: a switch-off heard mid-pass waits for it, then marks the day. A pass an accepted announce
    // started is registered, though the announcer records that verdict only after its listeners have heard it.
    let passing: Promise<unknown> = Promise.resolve();
    const pass = (accepted: boolean, run: (registered: () => boolean) => Promise<unknown>): void => {
        passing = passing
            .then(() => run(() => accepted || services.announcer.status().state === "registered"))
            .catch((error: Error) => logger.warn({ err: error }, "product usage: a pass failed"));
    };
    const usage = (accepted: boolean): void =>
        pass(accepted, (registered) =>
            reportUsage({
                historyRoot,
                logger,
                allowed,
                registered,
                isNew: async (day) => (await services.usage.turns({ to: day })).every((turn) => turn.day >= day),
                assemble: (day) => assembleDay(services, day),
                deliver: async (summary) => {
                    const delivery = await report("sandboxUsage", summary);
                    if (delivery === "dropped") {
                        logger.info({ day: summary.day }, "product usage: the platform did not take this day's summary; it is not sent again");
                    }
                    return delivery;
                },
            }),
        );
    const configuration = (accepted: boolean): void => {
        if (!CONFIGURATION_REPORTED) {
            return;
        }
        pass(accepted, (registered) =>
            reportConfiguration({
                historyRoot,
                allowed,
                registered,
                take: (last) => takeConfiguration(services, last),
                deliver: (setup) => report("sandboxConfiguration", setup),
            }),
        );
    };
    const stops = [
        services.announcer.onAccepted(() => {
            usage(true);
            configuration(true);
        }),
        services.guardrails.onSet(() => configuration(false)),
        services.sandboxSettings.onSet(() => {
            configuration(false);
            // A save that switches it off is dealt with at once, not at the next pass.
            void allowed()
                .then((on) => {
                    if (!on) {
                        usage(false);
                    }
                })
                .catch((error: Error) => logger.warn({ err: error }, "product usage: the settings could not be read after a save"));
        }),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
