import { join } from "node:path";
import { cleanMcpResult } from "../guard/mcp-output.js";
import { maskDeep, maskJson, maskTargets } from "../agent/tools/agent-redaction.js";
import { turnSecretAccess } from "../agent/run/harness/harness-servers.js";
import { daemonEndpoint, createTurnMountRoute } from "../agent/tools/turn-mounts.routes.js";
import { conversationJobSeeds, startDaemonJob } from "../agent/tools/jobs/daemon/daemon-jobs.js";
import { createJobLanes } from "../agent/tools/jobs/daemon/job-lanes.js";
import { judgeIndependentCommand } from "../agent/tools/command-judge.js";
import { workingNames } from "../bootstrap/working-now.js";
import type { Services } from "../composition.js";
import { cardDeps } from "../conversations/actor/card-deps.js";
import { turnRunOf } from "../conversations/actor/conversation-holdings.js";
import { queueDepsOf } from "../needs/queued/queued-calls.js";
import { createExtensionMcpEndpoint, createExtensionToolsEndpoint } from "../extensions/backend/extension-mcp.js";
import { createInboxEndpoint } from "../extensions/turn/inbox-mcp.js";
import { turnTickets } from "../extensions/turn/tool-grants.js";
import { createTurnDoors } from "../extensions/turn/tool-turn-doors.js";
import { ownCaller } from "../extensions/runtime/own.routes.js";
import { createMcpRemoteEndpoint } from "../capabilities/mcp-oauth/mcp-remote.js";
import { reachAllows } from "../secrets/credential-reach.js";
import { HOST_PEER, hostPeerRoutes } from "../hosts/host-peer.js";
import type { HostGuardDeps } from "../hosts/host-guard-deps.js";
import { createDevicesEndpoint, hostDevicesDeps } from "../hosts/devices/devices-server.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { createPhonePasswordsRoutes } from "../phones/phone-passwords.routes.js";
import { createPhoneWakeRoute, PHONE_PEER, phonePeerRoutes } from "../phones/phone-peer.js";
import { RUNNER_PEER, runnerPeerRoutes } from "../runners/runner-peer.js";
import { WEBEXT_PEER, webextPeerRoutes } from "../webext/webext-peer.js";
import { peerRouteTable } from "./peer-routes.js";
import { fileRestartResume } from "../system/restart-resume.js";
import { recordToolSchemas, ToolListingSchema } from "../logs/tool-schemas-log.js";
import { createRedeemRoute } from "./redeem-codes.js";
import { outputHoldout } from "../agent/run/decide/experiments.js";

// What the device gates ask when an agent would restart the sandbox it runs in: everything a restart would cut, leaving
// out the caller's own turn (hosts/host-guard-deps.ts). The one answer to "is it busy?" is bootstrap/working-now.ts.
const restartWorkOf = (services: Services) => (except: string | undefined) => workingNames(services, "restart", except);

// A device gate's turn, cards and judge, which come from above hosts/: handed to the MCP door here and to the `devices`
// command's app start (hosts/device-door.routes.ts), so both doors onto a computer meet the same gate.
export const hostGuardsOf = (services: Services): HostGuardDeps => ({
    cards: cardDeps(services),
    held: services.heldCards,
    queue: queueDepsOf(() => services),
    turnRun: (conversationId) => turnRunOf(services.conversations, conversationId),
    working: restartWorkOf(services),
    judge: (input, signal) => judgeIndependentCommand(services, input, signal),
    resumeAfterRestart: (at) => fileRestartResume(services.config.historyRoot).ask(at),
});

// The peer doors: each device, browser, phone and runner gets pairing, enrollment, roster, revoke and socket, and the
// one MCP door a turn reaches the bridged ones through, so each door's routes are built once for both.
export const peerDoorRawRoutes = defineRawRoutes((services: Services) => {
    const hostRoutes = hostPeerRoutes(services, hostGuardsOf(services));
    const webextRoutes = webextPeerRoutes(services);
    const phoneRoutes = phonePeerRoutes(services);
    const seedOf = conversationJobSeeds({ conversations: services.conversations, agents: services.agents, historyRoot: services.config.historyRoot });
    // SAFETY: maskDeep keeps a value's shape and changes only its strings.
    const mask = async <T>(value: T): Promise<T> => maskDeep(value, maskTargets(await services.secretRegistry())) as T;
    return {
        // What a device or sync command's short code is redeemed for: public, a device's first contact.
        "POST /system/redeem/{code}": createRedeemRoute({ codes: services.redeemCodes, sandboxUrl: () => services.config.sandbox.publicUrl }),
        ...peerRouteTable(HOST_PEER, hostRoutes),
        ...peerRouteTable(WEBEXT_PEER, webextRoutes),
        ...peerRouteTable(PHONE_PEER, phoneRoutes),
        // The editor hands over the push-relay channel it registered for a phone, which is what lets a call wake it.
        "POST /system/phones/{id}/wake": createPhoneWakeRoute(services),
        // The phone's autofill, saving to and filling from the owner's keyrings, on its own enrollment token.
        ...createPhonePasswordsRoutes({ phones: services.phones, link: services.keyringLink, pairings: services.phonePairings }),
        ...peerRouteTable(RUNNER_PEER, runnerPeerRoutes(services)),
        // Every MCP server a turn mounted in this daemon, behind one door: its browser routers, the machines and browsers
        // it was granted (their peer bridges), its extension cards' endpoints on the backend host, and the remote MCP
        // servers it reaches through a sign-in.
        "ALL /mcp/{mount}": createTurnMountRoute(
            services.turnMounts,
            {
                browser: (target, message, call) => target.router.handle(message, call.signal),
                daemon: daemonEndpoint,
                device: hostRoutes.mcp,
                devices: createDevicesEndpoint(hostDevicesDeps(services, hostRoutes.mcp)),
                webext: webextRoutes.mcp,
                phone: phoneRoutes.mcp,
                tools: createExtensionToolsEndpoint(services),
                inbox: createInboxEndpoint(createExtensionToolsEndpoint(services)),
                extension: createExtensionMcpEndpoint(services),
                remote: createMcpRemoteEndpoint({
                    capabilities: services.capabilities,
                    bearer: services.mcpSignIns.bearer,
                    reaches: async (conversationId, capability) => reachAllows(await services.credentialReach(conversationId), "capability", capability),
                    // The turn's own secret seam, gates and use ledger included, for the conversation the bearer names.
                    secrets: (conversationId, signal) => turnSecretAccess(services, { conversationId }, signal),
                    mask: async (message) => maskJson(message, maskTargets(await services.secretRegistry())),
                }),
            },
            async (tool, result, conversationId, resultChars) => {
                // allow(silent-catch): an unavailable settings store costs cleaning, never an already completed tool call.
                const settings = await services.sandboxSettings.get().catch(() => undefined);
                if (settings === undefined) {
                    return result;
                }
                return cleanMcpResult(tool, result, {
                    logsDir: join(services.config.historyRoot, "logs"),
                    spec: settings.outputCleaners,
                    holdout: outputHoldout(),
                    conversationId,
                    resultChars,
                });
            },
            mask,
            ({ server, kind, conversationId, result }) => {
                const listing = ToolListingSchema.safeParse(result);
                if (listing.success) {
                    // allow(silent-catch): the record is a measurement; a full disk costs it, never the listing the turn waits on.
                    void recordToolSchemas(join(services.config.historyRoot, "logs"), { server, kind, conversationId, listing: listing.data }).catch(() => undefined);
                }
            },
        ),
        // (2026-11-26) The doors an extension tool's call opens onto its turn (extensions/turn/tool-turn-doors.ts): the
        // turn's signed-in browser for an account it holds, the owner's browser it holds through the same peer door as
        // the agent's own calls, and a background job in its conversation.
        ...createTurnDoors({
            tickets: turnTickets,
            caller: (c) => ownCaller(services, c),
            capabilities: services.capabilities,
            mask,
            ownerBrowser: webextRoutes.mcp,
            seedOf,
            startJob: startDaemonJob,
            jobLanes: createJobLanes,
        }),
    };
});
