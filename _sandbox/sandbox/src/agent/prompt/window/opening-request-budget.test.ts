import { HARNESS_PROFILES, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { createTurnMounts } from "../../tools/turn-mounts.js";
import { harnessFloor } from "./harness-floors.js";
import {
    OPENING_LOOPS,
    type OpeningCapture,
    type OpeningLoop,
    openingCard,
    openingServices,
    projectedOpening,
    recordingLoops,
    runOpening,
} from "./opening-request.testing.js";

// The window gate refuses a turn by its loop's measured floor (harness-floors.ts), so a mount, a tool description or a note
// that grows an opening request past it lets a turn through that its model then refuses. Each turn is planned as the
// daemon plans it, its loop handed the request and run no further; the loop's own share was measured on the wire
// (e2e/opening-request-wire.e2e.test.ts) and is added back.

const browserServers = jest.fn();
jest.doMock("../../../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

beforeEach(() => {
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

// A working tree with nothing in it, as the turn-plan fixtures have, and a door no loop dials.
const CWD = "/nowhere/opening-request";
const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });

// An endpoint on this machine: a closed port, so the one probe planning makes (Pi asks a local server for llama-server's
// /props) is refused at once, and the server is taken for some other local one, as the wire suite's scripted model is.
const ENDPOINT = "http://127.0.0.1:9/v1";

const projected = async (loop: OpeningLoop, profile: HarnessProfile): Promise<number> => {
    const into: OpeningCapture = {};
    const services = openingServices(openingCard(ENDPOINT, profile, "local"), mounts, recordingLoops(mounts, into));
    const lease = rootExecution({ localCwd: CWD });
    await runOpening(services, { loop, profile, cwd: CWD, execution: lease.context }).finally(() => lease.release());
    if (into.share === undefined) {
        throw new Error(`the ${profile} turn on ${loop} handed its loop nothing`);
    }
    return projectedOpening(loop, profile, into.share);
};

test.each(OPENING_LOOPS.flatMap((loop) => HARNESS_PROFILES.map((profile) => [loop, profile] as const)))(
    "%s on the %s profile opens inside its floor",
    async (loop, profile) => {
        expect(await projected(loop, profile)).toBeLessThanOrEqual(harnessFloor(loop, profile) ?? 0);
    },
);
