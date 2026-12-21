import { HARNESS_PROFILES, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { createTurnMounts } from "../../tools/turn-mounts.js";
import { harnessFloor } from "./harness-floors.js";
import {
    LOOP_OWN,
    OPENING_LOOPS,
    type OpeningCapture,
    type OpeningLoop,
    STANDARD_OVER,
    openingBudget,
    openingCard,
    openingServices,
    projectedOpening,
    recordingLoops,
    runOpening,
} from "./opening-request.testing.js";

/* EACH LOOP'S OPENING REQUEST, HELD WITHOUT A CLI.

   What a model's server reads before a turn's first word is the loop's own instructions and tools, the sandbox's
   composed instructions and notes, and one definition per tool the sandbox mounts. On a lean turn all of it has to fit
   the design's 8k (contract models/harness/harness-profile.ts promptBudgetTokens), on a standard one 20k, and on every
   profile under the floor the window gate refuses a turn by (harness-floors.ts). Prompts and tool lists grow back once
   nobody is watching, so each turn below is planned the way the daemon plans it, its loop handed the request and run no
   further, and the sandbox's share of it measured: the instructions and notes it composed and the definitions of the
   daemon's tools it mounted, in the turn's dialect. The loop's own share was measured on the wire
   (e2e/opening-request-wire.e2e.test.ts, which checks it on every run) and is added back, with the servers outside
   programs add to a published image.

   A mount, a tool description or a note that grows a turn past its budget or its floor fails here. Raising either is a
   decision: say in the commit what the words buy, and measure the floor again on the wire. Standard is over its budget
   on every loop as measured (STANDARD_OVER); it is held at its floor until the profile carries less. */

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

const CASES = OPENING_LOOPS.flatMap((loop) => HARNESS_PROFILES.map((profile) => [loop, profile] as const));

test.each(CASES)("%s on the %s profile opens inside its budget and its floor", async (loop, profile) => {
    const tokens = await projected(loop, profile);
    const budget = openingBudget(profile);

    expect({
        loop,
        profile,
        tokens,
        overBudget: budget !== undefined && tokens > budget,
        overFloor: tokens > (harnessFloor(loop, profile) ?? 0),
    }).toEqual({
        loop,
        profile,
        tokens,
        overBudget: profile === "standard" && STANDARD_OVER.has(loop),
        overFloor: false,
    });
});

test("every loop's lean and standard turns are held, and every loop's floor was measured", () => {
    const held = OPENING_LOOPS.flatMap((loop) =>
        HARNESS_PROFILES.filter((profile) => openingBudget(profile) !== undefined && LOOP_OWN[loop][profile] > 0).map(
            (profile) => `${loop} ${profile}`,
        ),
    );
    const floors = OPENING_LOOPS.filter((loop) => HARNESS_PROFILES.every((profile) => harnessFloor(loop, profile) !== undefined));

    expect(held).toEqual(OPENING_LOOPS.flatMap((loop) => [`${loop} standard`, `${loop} lean`]));
    expect(floors).toEqual([...OPENING_LOOPS]);
});
