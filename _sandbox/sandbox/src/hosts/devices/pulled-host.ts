import type { Device, DeviceGap, DeviceReport } from "@intentic/sandbox-contract/schemas/devices";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import { opt } from "../../opt.js";
import type { PullResult } from "../device-reports.js";

// Maps os.platform()'s spelling (win32, darwin) to capability-card slugs; unknown tokens pass through as-is.
const PLATFORM_SLUGS: Record<string, string> = { win32: "windows", darwin: "macos", linux: "linux" };

// The capability card's platform wins when set; it's known even before the machine ever answers.
export const platformOf = (declared: string | undefined, report: DeviceReport | undefined): string | undefined =>
    declared ?? (report === undefined ? undefined : (PLATFORM_SLUGS[report.os] ?? report.os));

// One host pull as the pieces a row is assembled from: the machine's own description, where it lands, everything this
// side knows about the machine regardless of whether it described itself, and the gap standing in for a missing
// description. Containers sit in `known` rather than the report because they answer to their own switch.
export const pulledHost = (
    host: HostSummary,
    result: PullResult,
): {
    readonly report: DeviceReport | undefined;
    readonly platform: string | undefined;
    readonly known: Partial<Device>;
    readonly gap: DeviceGap;
} => {
    const report = "report" in result ? result.report : undefined;
    const platform = platformOf(host.platform, report);
    return {
        report,
        platform,
        known: {
            hostId: host.id,
            // A per-connection row names its card; a per-card summary's id is the card.
            card: host.card ?? host.id,
            online: host.online,
            ...(machineOfHost(host) === undefined ? {} : { machineId: machineOfHost(host) }),
            ...(platform === undefined ? {} : { platform }),
            ...(host.facts === undefined ? {} : { facts: host.facts }),
            ...(host.version === undefined ? {} : { agentVersion: host.version }),
            ...(host.lastSeen === undefined ? {} : { lastSeen: host.lastSeen }),
            ...opt("silentFor", result.silentFor),
            ...opt("manages", host.manages),
            ...(result.sandboxes === undefined ? {} : { sandboxes: [...result.sandboxes] }),
            ...(result.sandboxesUnread === undefined ? {} : { sandboxesUnread: result.sandboxesUnread }),
            ...(result.movedAway === undefined ? {} : { movedAway: [...result.movedAway] }),
        },
        // A result with neither half is not representable; "offline" keeps the fallback a named gap rather than none.
        gap: "gap" in result ? result.gap : "offline",
    };
};

// The computer a host connection is on: what its agent said at connect, else what its enrollment recorded when it last
// did (a side asleep since this daemon booted has no facts, and still has a machine).
export const machineOfHost = (host: HostSummary): string | undefined => host.facts?.machineId ?? host.environments[0]?.machineId;
