import { REACH_CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import type { GroupSamples } from "./context.ts";

// The fixture's paired Windows computer has a terminal already open for attach, refresh and close.
export const remoteSamples: GroupSamples<`remote`> = ({ host }) => ({
    status: { device: host },
    openScreen: { device: host },
    openTerminal: { device: host, environment: `native`, cols: 120, rows: 32 },
    attachTerminal: { device: host, session: `t-7Fq2pX` },
    refresh: { device: host, session: `t-7Fq2pX` },
    closeTerminal: { device: host, session: `t-7Fq2pX` },
    service: { device: host },
    changeService: { device: host, action: `install` },
    fixReach: { device: host, checks: [REACH_CHECK.sleep] },
});
