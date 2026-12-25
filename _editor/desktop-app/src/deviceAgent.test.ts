import { AGENT_STALL_AFTER_MS, type DeviceAgent } from "@intentic/sandbox-contract/schemas/devices";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { desktopAgentPanel } from "./deviceAgent";

// Judged by the contract's rules, on the reading's own clock: this app once re-implemented the skew and never read
// `lastTickAt`, so an agent whose loop had died read "running" here while the web said "stalled".
const CAPTURED_AT = 1_790_000_000_000;
const panel = (over: Partial<DeviceAgent> = {}) =>
    desktopAgentPanel({
        version: `1.318.0`,
        summary: `1 sandbox connected`,
        device: { links: [] },
        sync: {
            hostname: `rog`,
            os: `windows`,
            pairings: [],
            ports: [],
            agent: { running: true, pid: 8984, installed: `1.318.0`, build: `1.318.0`, ...over },
            capturedAt: CAPTURED_AT,
        },
    });

it.each<[string, Partial<DeviceAgent>, string, number]>([
    [`no pass reported yet`, {}, `running`, 0],
    [`a pass at the edge of the stall window`, { lastTickAt: CAPTURED_AT - AGENT_STALL_AFTER_MS }, `running`, 0],
    [`its last pass older than the stall window`, { lastTickAt: CAPTURED_AT - AGENT_STALL_AFTER_MS - 1 }, `stalled`, 1],
    [`its process gone`, { running: false, lastTickAt: 0 }, `stopped`, 1],
    [`an older build than the one installed`, { build: `1.317.0` }, `running`, 1],
    [`a working-tree install, never stale`, { installed: DEV_VERSION, build: `1.317.0` }, `running`, 0],
])(`reads an agent with %s`, (_, agent, word, notes) => {
    const drawn = panel(agent);
    expect([drawn?.state?.word, drawn?.notes.length]).toEqual([word, notes]);
});
