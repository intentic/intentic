import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { MachineConfig } from "../../environments/machine.js";

/* The first round of auto-prepare, over a fake config, fleet and ic: what it asks of ic, and when it asks nothing. */

const box = (slug: string, extra: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: "ghcr.io/intentic/sandbox:1",
    ...extra,
});

let config: MachineConfig | Error = {};
const asked: (readonly string[])[] = [];
// Read before they are mocked, so a file sharing these modules keeps everything but the two seams.
const sandboxes = { ...(await import("../tools/sandboxes.js")) };
const machine = { ...(await import("../../environments/machine.js")) };
const icRun = { ...(await import("../tools/ic-run.js")) };
jest.doMock("../../environments/machine.js", () => ({
    ...machine,
    readMachineConfig: async () => (config instanceof Error ? await Promise.reject(config) : config),
}));
jest.doMock("../tools/sandboxes.js", () => ({
    ...sandboxes,
    // On Windows, ic on Windows and ic in WSL list every sandbox on their one Docker engine; each side updates its own.
    fleet: async () => await Promise.resolve([box("work"), box("asleep", { running: false }), box("runner-abc123"), box("theirs", { keptElsewhere: "linux" })]),
}));
jest.doMock("../tools/ic-run.js", () => ({
    ...icRun,
    runIc: async (args: readonly string[]) => {
        asked.push(args);
        return await Promise.resolve({ code: 0, output: "intentic: pulling…\nintentic: 1.2.3 is downloaded and built\n" });
    },
}));
const { startAutoPrepare } = await import("./auto-prepare.js");

// Past the first round's latest start: five minutes after start, plus up to thirty of jitter.
const FIRST_ROUND_LATEST_MS = 36 * 60_000;

const firstRound = async (): Promise<string[]> => {
    jest.useFakeTimers();
    const lines: string[] = [];
    const prepare = startAutoPrepare((line) => lines.push(line));
    await advanceTimersByTimeAsync(FIRST_ROUND_LATEST_MS);
    prepare.stop();
    return lines;
};

beforeEach(() => void (asked.length = 0));
afterEach(() => jest.useRealTimers());

// Without `--auto`, ic would run the attended flow's judgement calls unattended.
test("only this side's running, person-owned sandboxes are prepared, unattended, and ic's last sentence is said", async () => {
    config = {};
    expect(await firstRound()).toEqual(["auto-prepare work: intentic: 1.2.3 is downloaded and built"]);
    expect(asked).toEqual([["sandbox", "prepare", "work", "--auto"]]);
});

// The switch is re-read every round, from a file that can fail to read: that round may be the one the switch is off.
test("switched off, or with a machine config that does not read, nothing is prepared", async () => {
    config = { sandboxUpdates: false };
    expect(await firstRound()).toEqual([]);
    config = new SyntaxError("machine.json: Unexpected token");
    expect(await firstRound()).toEqual(["auto-prepare: skipped this round — machine.json: Unexpected token"]);
    expect(asked).toEqual([]);
});
