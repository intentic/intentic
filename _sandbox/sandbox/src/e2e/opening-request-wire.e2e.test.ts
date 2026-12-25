import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { packageRoot } from "@intentic/constants/node";
import { type FakeModel, startFakeModel } from "@intentic/fake-model";
import { HARNESS_PROFILES, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { unstubbed } from "@intentic/testing";
import { e2eTier } from "@intentic/testing/e2e";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { onPath } from "../image/on-path.js";
import { harnessFloor } from "../agent/prompt/window/harness-floors.js";
import {
    LOOP_OWN,
    OPENING_LOOPS,
    type OpeningCapture,
    type OpeningLoop,
    STANDARD_OVER,
    loopOwnTolerance,
    openingBudget,
    openingCard,
    openingMarker,
    openingServices,
    outsideServers,
    recordingLoops,
    requestSize,
    runOpening,
} from "../agent/prompt/window/opening-request.testing.js";
import { runAgent } from "../agent/run/harness/claude-code-runner.js";
import { createTurnMounts, type TurnMounts } from "../agent/tools/turn-mounts.js";
import { createTurnMountRoute, daemonEndpoint, type MountEndpoints } from "../agent/tools/turn-mounts.routes.js";
import { createCodexAgent } from "../runtimes/codex/codex-agent.js";
import { codexBinary } from "../runtimes/codex/codex-path.js";
import { writeCodexConfig } from "../runtimes/codex/codex-config.js";
import { openCodeRouteEntries } from "../runtimes/opencode/hosted/opencode-routes.js";
import { createOpenCodeAgent, createOpenCodeRunner } from "../runtimes/opencode/opencode-agent.js";
import { createOpenCodeService, type OpenCodeService } from "../runtimes/opencode/opencode.js";
import { createPiAgent } from "../runtimes/pi/pi-agent.js";
import { piSpawner } from "../runtimes/pi/pi-rpc.js";
import { rootExecution } from "../workload/agent-execution.testing.js";

/* WHAT EACH LOOP SENDS BEFORE THE FIRST WORD, ON THE WIRE (2026-12-05).

   One endpoint turn per loop and profile, planned by the daemon's own planner on a fresh sandbox's mounts (the MCP door
   served for real, the daemon's servers behind it) and run on the real CLI at the image's pin against a scripted model,
   whose first request is measured: its system text, its tool definitions and its messages, at the o200k estimate
   (opening-request.testing.ts says how each is read). It fails where
   - a lean turn's request is over the design's 8k, or a standard one is over its 20k without being named over;
   - a request, with the outside programs' servers a published image adds, is over its loop's floor (harness-floors.ts);
   - the loop's own share has moved past its tolerance from LOOP_OWN, which the suite without a CLI
     (prompt/window/opening-request-budget.test.ts) adds back: a pin bump that grew a preset or a built-in tool.
   Each failure prints the measured numbers; a floor or LOOP_OWN moved on purpose is measured here again. Needs every
   loop's CLI (claude, opencode, pi, codex) on PATH. */

const browserServers = jest.fn();
jest.doMock("../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

const tier = e2eTier("opening request wire", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

const KEY = "intentic-opening-request";
const TURN_TIMEOUT_MS = 180_000;
const PREVIOUS_HOME = process.env["HOME"];
const PREVIOUS_CONFIG_HOME = process.env["XDG_CONFIG_HOME"];

const restoreEnvironment = (): void => {
    if (PREVIOUS_HOME === undefined) {
        delete process.env["HOME"];
    } else {
        process.env["HOME"] = PREVIOUS_HOME;
    }
    if (PREVIOUS_CONFIG_HOME === undefined) {
        delete process.env["XDG_CONFIG_HOME"];
    } else {
        process.env["XDG_CONFIG_HOME"] = PREVIOUS_CONFIG_HOME;
    }
};

// The daemon's MCP door on a port of its own: the daemon's servers answered as in the daemon, an extension's backend
// answering with no tools (outsideServers counts those).
const noTools: MountEndpoints["tools"] = async (_target, message) => {
    if (message.method === "initialize") {
        const result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "extension", version: "0" } };
        return { jsonrpc: "2.0", id: message.id ?? null, result };
    }
    return message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result: { tools: [] } };
};

interface Door {
    readonly mounts: TurnMounts;
    readonly close: () => Promise<void>;
}

const openDoor = async (): Promise<Door> => {
    let base = "";
    const mounts = createTurnMounts({ baseUrl: () => base });
    const app = new Hono<AppEnv>().all(
        "/mcp/:mount",
        createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { daemon: daemonEndpoint, tools: noTools })),
    );
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    // SAFETY: a server listening on a TCP port answers its address as one.
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/mcp`;
    return { mounts, close: async () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

// The CLIs a published image carries for each loop, Claude Code's being the Agent SDK's own; asked for but missing is a
// failure that names the pack, never a skip.
const missingCli = async (): Promise<string | undefined> => {
    if ((await codexBinary()) === undefined) {
        return "codex";
    }
    for (const cli of ["opencode", "pi"] as const) {
        if (!(await onPath(cli))) {
            return cli;
        }
    }
    return undefined;
};

const CASES = OPENING_LOOPS.flatMap((loop) => HARNESS_PROFILES.map((profile) => [loop, profile] as const));

describe.skipIf(!tier.runs)(tier.title, () => {
    const fleet = memoryFleet();
    let model: FakeModel;
    let door: Door;
    let root: string;
    let tree: string;
    let codexHome: string;
    let openCode: OpenCodeService;
    // The services of the turn being run, which the shared OpenCode server reads its routes from.
    let current: Services | undefined;

    beforeAll(async () => {
        const missing = await missingCli();
        if (missing !== undefined) {
            throw new Error(
                `the opening request tier was asked for but no ${missing} binary resolves: install the ${missing} pack (image-packs/${missing}.Dockerfile), or unset INTENTIC_E2E_PROVIDERS to stand the tier down deliberately`,
            );
        }
        model = await startFakeModel({ respond: () => ({ text: "done" }) });
        door = await openDoor();
        browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
        root = await mkdtemp(join(tmpdir(), "opening-request-"));
        // The turn's working tree: empty, so its notes say what a fresh sandbox's would.
        tree = join(root, "tree");
        await mkdir(tree);
        // A developer's global skills and provider configuration are not part of a released CLI's opening request.
        process.env["HOME"] = root;
        process.env["XDG_CONFIG_HOME"] = join(root, `config`);
        codexHome = join(root, "codex");
        await writeCodexConfig(codexHome, "");
        openCode = createOpenCodeService(join(root, "xdg"), {
            routes: async () => (current === undefined ? [] : openCodeRouteEntries(current)),
            // CI installs the CLI separately from the image. Load the skills the image bakes in.
            skills: [join(packageRoot(import.meta.url), "seed-skills")],
            shellDir: join(root, "opencode-shell"),
        });
    });
    afterAll(async () => {
        restoreEnvironment();
        await openCode.stop();
        await model.close();
        await door.close();
        await rm(root, { recursive: true, force: true });
    });

    // The real loops, each sent to the scripted model the card names, as its arm's route would send it.
    const realLoops = (): Partial<Services> => ({
        agent: (request) => runAgent(fleet.conversations, { ...request, credential: { kind: "routed", baseUrl: model.baseUrl, authToken: KEY } }),
        piAgent: createPiAgent(piSpawner(join(root, "pi-sessions"))),
        grokAgent: createOpenCodeAgent(createOpenCodeRunner(openCode)),
        codexAgent: (request) =>
            createCodexAgent({ codexHome })({ ...request, credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: KEY } }),
    });

    const opening = async (loop: OpeningLoop, profile: HarnessProfile) => {
        const into: OpeningCapture = {};
        const card = openingCard(`${model.baseUrl}/v1`, profile, KEY);
        const services = openingServices(card, door.mounts, { ...recordingLoops(door.mounts, into, realLoops()), openCode, codexHome });
        current = services;
        const before = model.requests.length;
        const lease = rootExecution({ localCwd: tree });
        const events = await runOpening(services, { loop, profile, cwd: tree, execution: lease.context }).finally(() => lease.release());
        const first = model.requests.slice(before).find((request) => JSON.stringify(request).includes(openingMarker({ loop, profile })));
        if (first === undefined || into.share === undefined) {
            throw new Error(`no request reached the model: ${JSON.stringify(events.filter((event) => event.kind === "error"))}`);
        }
        return { size: requestSize(first), share: into.share };
    };

    test.each(CASES)(
        "%s on the %s profile opens inside its budget and its floor",
        async (loop, profile) => {
            const { size, share } = await opening(loop, profile);
            const budget = openingBudget(profile);
            const published = size.total + outsideServers(loop, profile);
            const own = size.total - share.composed - share.tools;
            const measured = { loop, profile, ...size, published, own };

            expect({
                ...measured,
                overBudget: budget !== undefined && published > budget,
                overFloor: published > (harnessFloor(loop, profile) ?? 0),
                ownMoved: Math.abs(own - LOOP_OWN[loop][profile]) > loopOwnTolerance(size.total),
            }).toEqual({
                ...measured,
                overBudget: profile === "standard" && STANDARD_OVER.has(loop),
                overFloor: false,
                ownMoved: false,
            });
        },
        TURN_TIMEOUT_MS,
    );
});
