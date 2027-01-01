import { hostname } from "node:os";
import { SingleFlight } from "@intentic/base/async";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import type { DaemonDeviceToolName } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { asZone, type CivilDay, UTC, wallClockIn, wallClockInstant, type Zone } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { usageAnswer } from "./usage-answer.js";
import { USAGE_KEPT_MS, type UsageStore } from "./usage-store.js";

/* `os_usage`: WHAT USED A PC ON INTENTIC OS, asked by an agent (2026-12-28). It answers from what this sandbox keeps
   (usage-store.ts) and never asks the PC, so last night has an answer while the PC is off. That is why it is the daemon's
   own tool on the devices server and not one the machine agent serves (devices-server.ts). */

const NAME = "os_usage" satisfies DaemonDeviceToolName;

const UNITS: Readonly<Record<string, number>> = { m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 };
const LENGTH = /^(\d{1,4})\s*([mhd])$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

const lengthOf = (text: string): number | undefined => {
    const [, count, unit = ""] = LENGTH.exec(text.trim()) ?? [];
    return count === undefined ? undefined : Number(count) * (UNITS[unit] ?? 0);
};

/** A moment as it was asked: "12h" ago, a time with its offset, or one without, on the clock the answers are on. */
export const momentOf = (text: string, now: number, zone: Zone): number | undefined => {
    const ago = lengthOf(text);
    if (ago !== undefined) {
        return now - ago;
    }
    const [, day, hours = "0", minutes = "0"] = WALL_CLOCK.exec(text.trim()) ?? [];
    const at = day === undefined ? Date.parse(text) : wallClockInstant(day as CivilDay, Number(hours), Number(minutes), zone);
    return Number.isNaN(at) ? undefined : at;
};

const UsageArgsSchema = z.object({
    since: z.string().max(40).optional().describe('From when: "2026-12-27T22:00", or "12h", "3d" ago. Default 24h ago.'),
    until: z.string().max(40).optional().describe("Until when, written the same way. Default now."),
    every: z
        .string()
        .max(10)
        .optional()
        .describe('Also a row for every piece of this length: "15m", "1h", "1d". Finest is 5m, and 1h for what is over a week old.'),
});

/** What a computer last said of itself, as far as this sandbox still knows it. */
export interface UsageDevice {
    /** Its card's platform. */
    readonly platform: string;
    /** Whether it ever connected with this card. */
    readonly enrolled: boolean;
    readonly online: boolean;
    readonly lastSeen?: number | undefined;
    /** Missing until it connects after this sandbox started. */
    readonly facts?: DeviceFacts | undefined;
}

export interface UsageToolDeps {
    readonly store: Pick<UsageStore, "read" | "span">;
    readonly device: (id: string) => Promise<UsageDevice | undefined>;
    // Lighter lookup for tools/list filtering: skips enrollment checks when only platform and facts are read.
    readonly peek?: (id: string) => Promise<Pick<UsageDevice, "platform" | "facts"> | undefined>;
    readonly zone: () => Promise<Zone>;
    readonly now: () => number;
    /** The part this sandbox's own container is counted as on the PC that runs it. */
    readonly own: string;
}

// Why there is nothing at all of a computer, from the first thing that is missing.
const whyNone = (id: string, device: UsageDevice | undefined): string => {
    if (device === undefined || !device.enrolled) {
        return `"${id}" has never connected to this sandbox, so nothing of its use is here.`;
    }
    if (device.facts === undefined && device.platform === "linux") {
        return `"${id}" has not connected since this sandbox started, and nothing of its use was handed over before, so what it runs is not known here.`;
    }
    if (device.facts?.intenticOs === undefined) {
        return `"${id}" does not run Intentic OS, and only that counts what uses the computer.`;
    }
    return `"${id}" has handed nothing over. Most likely its own setting \`telemetry\` is not \`send\`: the default is \`local\`, with which the figures stay on the computer, and only its owner changes that. \`ic os telemetry show --json\` on it says, in \`telemetry\`.`;
};

// Where the figures end before the time that was asked for, what that most likely means.
const whyEnded = (device: UsageDevice | undefined): string =>
    device?.online === true
        ? "It is connected, so either its setting `telemetry` is no longer `send`, or the rest comes within a quarter of an hour."
        : "It is not connected now. What it counted since comes when it connects again.";

// Later than a round of the agent's and the step it was in.
const LATE_MS = 40 * 60_000;

const answer = async (deps: UsageToolDeps, id: string, args: z.output<typeof UsageArgsSchema>): Promise<Record<string, unknown>> => {
    const now = deps.now();
    const zone = await deps.zone();
    const until = Math.min(now, momentOf(args.until ?? "0m", now, zone) ?? Number.NaN);
    const since = Math.max(now - USAGE_KEPT_MS, momentOf(args.since ?? "24h", args.since === undefined ? until : now, zone) ?? Number.NaN);
    if (Number.isNaN(until) || Number.isNaN(since)) {
        return textResult('`since` and `until` are times like "2026-12-27T22:00", or how long ago, like "12h" or "3d".', true);
    }
    if (since >= until) {
        return textResult(`\`since\` (${wallClockIn(since, zone)}) has to be before \`until\` (${wallClockIn(until, zone)}, ${zone}).`, true);
    }
    const everyMs = args.every === undefined ? undefined : lengthOf(args.every);
    if (args.every !== undefined && (everyMs === undefined || everyMs === 0)) {
        return textResult('`every` is a length like "15m", "1h" or "1d".', true);
    }
    const [span, device] = await Promise.all([deps.store.span(id), deps.device(id)]);
    if (span === undefined) {
        return textResult(`There are no usage figures of "${id}". ${whyNone(id, device)}`);
    }
    const said = usageAnswer(await deps.store.read(id, since, until), {
        device: id,
        since,
        until,
        everyMs: everyMs === undefined ? undefined : Math.max(everyMs, 5 * 60_000),
        zone,
        own: deps.own,
    });
    const ended =
        until - span.until > LATE_MS ? `Its last figures here are of ${wallClockIn(span.until, zone)} (${zone}). ${whyEnded(device)}` : undefined;
    if (said === undefined) {
        const held = `This sandbox has figures of "${id}" from ${wallClockIn(span.since, zone)} to ${wallClockIn(span.until, zone)} (${zone}), and none between ${wallClockIn(since, zone)} and ${wallClockIn(until, zone)}.`;
        return textResult([held, ended ?? "It was off then, or did not hand them over."].join(" "));
    }
    return textResult([said, ...(ended === undefined ? [] : ["", ended])].join("\n"));
};

/** The tool, called with the card it is asked about. */
export const usageTool = (deps: UsageToolDeps): McpTool<string> =>
    tool({
        name: NAME,
        description:
            "What used a computer on Intentic OS over a time: its CPU, memory, disk, network, energy and battery, its parts and programs with the most first, and its versions side by side where it was updated in between. Answers from what this sandbox keeps for 90 days, so also for last night with the computer off. Only of a computer whose own setting sends it; the answer says so where there is nothing.",
        effect: "read",
        input: UsageArgsSchema,
        run: async (args, id: string) => await answer(deps, id, args),
    });

type UsageServices = Pick<Services, "capabilities" | "hostHub" | "hosts" | "osUsage" | "sandboxSettings">;

/** What the tool reads of this sandbox. */
export const usageToolDeps = (services: UsageServices): UsageToolDeps => {
    const readCards = new SingleFlight<string, readonly Capability[]>();
    const cardOf = async (id: string) => {
        const cards = await readCards.run("list", () => services.capabilities.list());
        const card = cards.find((entry) => entry.kind === "device" && entry.id === id);
        return card?.kind === "device" ? card : undefined;
    };
    return {
        store: services.osUsage,
        peek: async (id) => {
            const card = await cardOf(id);
            if (card === undefined) {
                return undefined;
            }
            return { platform: card.config.platform, facts: services.hostHub.state(id).facts };
        },
        device: async (id) => {
            const card = await cardOf(id);
            if (card === undefined) {
                return undefined;
            }
            const state = services.hostHub.state(id);
            return {
                platform: card.config.platform,
                enrolled: await services.hosts.enrolled(id),
                online: state.online,
                lastSeen: state.lastSeen,
                facts: state.facts,
            };
        },
        zone: async () => asZone((await services.sandboxSettings.get()).timezone) ?? UTC,
        now: Date.now,
        // A container's name for itself is the start of its id, as the system names its part.
        own: `work/${hostname()}`,
    };
};

/**
 * The computers the tool may have something to say of: those with figures here, those on Intentic OS, and a Linux one
 * that has not said yet what it runs. None of the granted ones is, and the tool is not listed.
 */
export const usageDevices = async (deps: Pick<UsageToolDeps, "store" | "device" | "peek">, ids: readonly string[]): Promise<string[]> => {
    const inspect = deps.peek ?? deps.device;
    const may = await Promise.all(
        ids.map(async (id) => {
            const device = await inspect(id);
            const unknown = device?.facts === undefined && device?.platform === "linux";
            return unknown || device?.facts?.intenticOs !== undefined || (await deps.store.span(id)) !== undefined;
        }),
    );
    return ids.filter((_id, at) => may[at] === true);
};
