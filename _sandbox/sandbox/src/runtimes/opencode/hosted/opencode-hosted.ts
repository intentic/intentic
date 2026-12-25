import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { withOpenCodeToolNames } from "../opencode-mcp.js";
import {
    type AdapterHealth,
    attemptProbe,
    healthReady,
    healthUnavailable,
    healthUnknown,
    privacyTurnRefusal,
} from "../../../agent/providers/adapter.js";
import type { OpenCodeCredential } from "../../../agent/providers/agent-request.js";
import { engineMissing, enginesReady } from "../../../agent/providers/provider-module.js";
import { resolveRoute, type RouteDeps, routeReadiness } from "../../../agent/providers/routes/model-routes.js";
import type { Services } from "../../../composition.js";
import { sharedServerRefusal } from "../../../privacy/harness-route.js";
import { doorServed, type DoorToolsDeps } from "../../daemon-tools/door-tools.js";
import { openCodeRouteId } from "./opencode-routes.js";

// Another provider's model on the OpenCode loop: its route (agent/providers/routes/model-routes.ts) is one of the
// provider entries the shared server was booted with (opencode-routes.ts), and the turn names that entry.

// What a hosted turn is planned from: the route's stores, the shared server whose providers it checks, and the loop.
export type OpenCodeHostedDeps = DoorToolsDeps & RouteDeps & Pick<Services, "grokAgent" | "openCode" | "privacyShield">;

export const planOpenCodeRouteTurn = doorServed<OpenCodeHostedDeps, OpenCodeCredential>(async (services, input, context) => {
    const resolved = await resolveRoute(services, { provider: input.agent, loop: "opencode", account: input.account, model: input.model });
    if (!resolved.ok) {
        return resolved;
    }
    const { route } = resolved;
    // The shared server fixes its providers' base URLs at spawn, so a shield turned on since may not be in front yet.
    const refused = await sharedServerRefusal(services.privacyShield, services.openCode.shielded, route.shield, input.conversationId);
    if (refused !== undefined) {
        return privacyTurnRefusal(refused);
    }
    return {
        ok: true,
        loop: services.grokAgent,
        request: {
            ...context.base,
            spec: { ...context.base.spec, model: route.model },
            tools: withOpenCodeToolNames(context.base.tools, input.conversationId),
            credential: { kind: "opencode-route", providerID: openCodeRouteId(route.provider, route.account) },
        },
        account: route.attribution,
        mounts: { onDemand: true },
    };
});

// Whether OpenCode can host this provider now: the binary in the image, and a route its turn could take.
export const openCodeRouteHealth = async (services: Pick<Services, "capabilities" | "cliProxy" | "config" | "minted">, provider: AgentProvider): Promise<AdapterHealth> => {
    const readiness = await attemptProbe(() => routeReadiness(services, provider, "opencode"));
    if (readiness === undefined) {
        return healthUnknown();
    }
    if (!readiness.ready) {
        return healthUnavailable(readiness.detail);
    }
    return (await enginesReady({ engines: ["opencode"] })) ? healthReady() : healthUnavailable(engineMissing("the OpenCode CLI", "OpenCode"));
};
