import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { NetdiskLink } from "@intentic/sandbox-contract/schemas/netdisk";
import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { WebExtSummary } from "@intentic/sandbox-contract/schemas/webext";

// The live answers no stored config holds: the machine and browser rosters, tunnels and disks as the kernel has them,
// and the daemon's one device registry.
export interface ConnectionSources {
    readonly host: (id: string) => HostSummary | undefined;
    readonly browser: (id: string) => WebExtSummary | undefined;
    readonly phone: (id: string) => PhoneSummary | undefined;
    readonly vpn: readonly VpnLink[];
    readonly netdisk: readonly NetdiskLink[];
    readonly devices: readonly Device[];
}
