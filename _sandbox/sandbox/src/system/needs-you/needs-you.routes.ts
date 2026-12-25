import { readdir } from "node:fs/promises";
import { SingleFlight } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { sandboxContract } from "@intentic/sandbox-contract";
import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { type HostedBuildStanding, readNeedsYou } from "@intentic/sandbox-contract/models/needs-you/needs-rule";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { createRouterClient, implement, ORPCError, type Router } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { movedExtensionRecommendations } from "../../capabilities/offers/moved-extensions.js";
import type { Services } from "../../composition.js";
import { ownSlug } from "../../hosts/self-host.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { platformSelfDoor } from "../updates/hosted-self-change.js";

// GET /system/needs-you: the contract's own rule (models/needs-you/needs-rule.ts) over this daemon's own procedures, each asked as
// the caller, so a row says nothing its reader could not have read for themselves. `router` is the assembled router, late
// since this route is a part of it.

// The platform tells a sandbox nothing of its build while it runs, and the swap at its end is given a window by the clock
// alone (hosted-build-phase.ts): while a list says "building", its readers are told to read it again.
const BUILDING_AGAIN_MS = 30_000;

const hostedBuild = async (services: Services): Promise<HostedBuildStanding> => {
    const answer = await platformSelfDoor(services.config).build();
    if (answer.data === undefined) {
        throw new Error(answer.refusal ?? "the platform answered nothing of the build");
    }
    return answer.data;
};

export const createNeedsYouRoutes = (services: Services, router: () => Router<typeof sandboxContract, OrpcContext>) => {
    const i = implement(systemContract).$context<OrpcContext>();
    const hosted = services.config.sandbox.vm;
    // Coalesces concurrent GET /system/needs-you reads per caller (multiple tabs reacting to one /events frame) so 14
    // internal RPC procedures run once instead of N times in parallel; zero stale TTL so sequential reads stay fresh.
    const flights = new SingleFlight<string, { readonly rows: Awaited<ReturnType<typeof readNeedsYou>> }>();
    let again: ReturnType<typeof setTimeout> | undefined;
    return {
        needsYou: i.needsYou.handler(async ({ context }) => {
            const caller = context.identity;
            const key = caller === undefined ? "" : `${caller.email}\0${caller.tier}`;
            return flights.run(key, async () => {
                const client = createRouterClient(router(), {
                    context,
                    interceptors: [
                        // The tier floor stands in front of the HTTP door (app.ts), which a call in process does not pass.
                        ({ procedure, next }) => {
                            const { method = "POST", path } = procedure["~orpc"].route;
                            const refused = caller === undefined || path === undefined ? undefined : memberRefusal(caller, method, path);
                            if (refused !== undefined) {
                                throw new ORPCError("FORBIDDEN", { message: refused.error });
                            }
                            return next();
                        },
                    ],
                });
                const rows = await readNeedsYou({
                    client,
                    // No identity is the owner's own tool or a loopback run.
                    maintains: caller === undefined || tierAtLeast(caller.tier, "maintainer"),
                    hosted,
                    slug: () => ownSlug(services),
                    hostedBuild: () => hostedBuild(services),
                    topLevel: () => readdir(services.workspace.root),
                    // Not `capabilities.list`, which has every card's status probed again.
                    movedExtension: async () => {
                        const [active, dismissed] = await Promise.all([services.capabilities.list(), services.capabilityDismissals.list()]);
                        return (await movedExtensionRecommendations(services.workspace.root, active, dismissed))[0]?.reason;
                    },
                    failed: (error) => {
                        if (!(error instanceof ORPCError && error.code === "FORBIDDEN")) {
                            services.logger.info({ err: errorMessage(error) }, "needs you: one of its reads failed; the list goes on without what it would say");
                        }
                    },
                });
                if (hosted && again === undefined && rows.some((row) => row.kind === "building")) {
                    again = setTimeout(() => {
                        again = undefined;
                        publishRuntimeChange("needs-you");
                    }, BUILDING_AGAIN_MS);
                    again.unref();
                }
                return { rows };
            });
        }),
    };
};
