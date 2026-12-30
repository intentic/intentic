import { portsContract } from "@intentic/sandbox-contract/contracts/ports.contract";
import { portUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { identifyPort } from "./port-identity.js";
import { daemonListenerPorts, marksOf, unambiguousListeners, vetEndpoint } from "./port-vet.js";
import { forwardRunnerPort, type RunnerPortDeps } from "../runners/live/runner-ports.js";
import { preferredListeners, type ListeningPort } from "./port-scan.js";
import { extensionProcessIndex } from "../extensions/extension-processes.js";
import type { ExtensionHost } from "../capabilities/extension-inventory/installed-extensions.js";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { publicAddressOf } from "../env.config.js";
import { isPortsAlone } from "../auth/actor.js";
import { createPreviewGuardRoutes } from "./preview-guard.routes.js";
import type { BridgeHeads } from "../git/remote/bridge-heads.js";
import type { PortClaim } from "../agent/tools/jobs/port-owners.js";

// list scans procfs on demand, no background poller; forward/unforward drive the slot table. Forwarding is the explicit
// exposure gesture: a preview is public once forwarded; the daemon's own surfaces are never listed.

// ExtensionHost is only for naming a supervised service by its extension (port 40085 becomes "the discord extension's
// gateway", not `node dist/gateway.js`); narrowed rather than pulling in more of Services.
type PortsRoutesDeps = Pick<
    Services,
    "auth" | "config" | "deviceTunnels" | "portForwards" | "previewGuards" | "scanPorts" | "serviceProcesses" | "workspace"
> &
    RunnerPortDeps &
    ExtensionHost & {
        readonly claimsOf?: (listeners: readonly ListeningPort[]) => Promise<ReadonlyMap<ListeningPort, PortClaim>>;
        // Every repository's branch and tip for a paired computer's git bridge (git/remote/bridge-heads.ts); absent, the
        // list carries none and the device asks over SSH as it did before.
        readonly bridgeHeads?: BridgeHeads;
    };

export const createPortsRoutes = (services: PortsRoutesDeps) => {
    const i = implement(portsContract).$context<OrpcContext>();
    const { zone, sandboxId } = publicAddressOf(services.config);
    // The daemon's own listeners (oRPC server, preview proxy, sshd); everything else is the user's to forward.
    const reserved = daemonListenerPorts(services.config);

    return {
        list: i.list.handler(async ({ context }) => {
            const listeners = await services.scanPorts();
            const claims = await services.claimsOf?.(listeners);
            const sync = context.headers.has("x-intentic-sync");
            const eligible = sync ? new Set(unambiguousListeners(listeners)) : undefined;
            // A tunnel to one of the owner's computers is that computer's own port: mirrored back, it would loop.
            const tunnels = services.deviceTunnels.ports();
            // Read once for the whole list, not per row, to avoid re-reading the extensions directory per port. A
            // failure here costs one row's name, never the list, since the desktop mirror reconciles against this route
            // on a loop.
            const extensionProcesses = await extensionProcessIndex(services).catch(() => new Map());
            const serviceSessions = new Map(services.serviceProcesses.list().flatMap(({ leader, key }) => (leader === undefined ? [] : [[leader, key] as const])));
            const attribution = { workspaceRoot: services.workspace.root, extensionProcesses, serviceSessions };
            // Only a desktop-sync caller follows the sandbox's git; the editor's and an agent's lists stay as they were. A
            // computer paired for ports alone follows none, and is told no repository's branches.
            const heads = services.bridgeHeads !== undefined && sync && !isPortsAlone(context.actor) ? { bridgeHeads: await services.bridgeHeads.list() } : {};
            return {
                ...heads,
                ports: preferredListeners(listeners)
                    .filter((listener) => !eligible || (eligible.has(listener) && !claims?.get(listener)?.uncertain))
                    .filter(({ port }) => !reserved.has(port) && !tunnels.has(port))
                    .map((listener) => {
                        const slot = services.portForwards.slotOf(listener.port, { socket: listener.socket, marks: marksOf(listener) });
                        const url = slot !== undefined ? portUrl(slot, zone, sandboxId) : undefined;
                        const { owner, job } = claims?.get(listener) ?? {};
                        const { socket: _socket, kernelSession: _kernelSession, ...row } = listener;
                        const summary = Object.assign(
                            { forwarded: slot !== undefined },
                            row,
                            identifyPort(listener, attribution),
                            job ? { job } : {},
                            owner ? { owner } : {},
                        );
                        return url === undefined ? summary : Object.assign(summary, { previewUrl: url });
                    }),
            };
        }),
        forward: i.forward.handler(async ({ input, context }) => {
            if (input.runner !== undefined) {
                return await forwardRunnerPort(services, context.actor.reach, input.runner, input.port, (slot) => portUrl(slot, zone, sandboxId));
            }
            const listeners = await services.scanPorts();
            const endpoint = vetEndpoint(input.port, listeners, reserved, services.deviceTunnels.ports());
            if (endpoint.refused !== undefined) {
                throw new ORPCError(listeners.some(({ port }) => port === input.port) || reserved.has(input.port) ? "BAD_REQUEST" : "NOT_FOUND", {
                    message: endpoint.refused,
                });
            }
            // The listener's dial host rides into the forward; a `localhost` bind can be ::1-only (Vite).
            const slot = await services.portForwards.forward(input.port, endpoint.host, endpoint);
            const url = portUrl(slot, zone, sandboxId);
            return url === undefined ? {} : { previewUrl: url };
        }),
        unforward: i.unforward.handler(({ input }) => {
            if (input.runner === undefined) {
                services.portForwards.unforward(input.port);
            } else {
                services.portForwards.unforwardRunner(input.runner, input.port);
            }
            return { ok: true } as const;
        }),
        ...createPreviewGuardRoutes(services),
    };
};
