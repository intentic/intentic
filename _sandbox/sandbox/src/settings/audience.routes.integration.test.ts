import { unstubbed } from "@intentic/testing";
import type { SandboxMode } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { call } from "@orpc/server";
import type { ProvenCaller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { createAudienceRoutes } from "./audience.routes.js";

// The words the editor uses follow how the sandbox runs, plain on a hands-off sandbox and git's on a hands-on one, the same
// for everyone on it. An older editor may still send a person's own choice: it is never kept.

const routesOn = (mode: SandboxMode = "hands-on") =>
    createAudienceRoutes(
        unstubbed<Pick<Services, "sandboxSettings">>("services", {
            sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
                get: async () => SandboxSettingsSchema.parse({ mode }),
            }),
        }),
    );

// The call as this person makes it; no address is the loopback caller, who has no member identity.
const as = (email: string | undefined) => {
    const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/settings/audience" };
    if (email !== undefined) {
        const identity: ProvenCaller = { email, tier: "collaborator", methods: ["google"] };
        context.identity = identity;
    }
    return { context };
};

test("everyone reads what the sandbox's mode speaks", async () => {
    await expect(call(routesOn("hands-on").audience, undefined, as("ann@example.com"))).resolves.toEqual({ audience: "developer", mode: "hands-on" });
    await expect(call(routesOn("hands-off").audience, undefined, as("ann@example.com"))).resolves.toEqual({ audience: "maker", mode: "hands-off" });
    await expect(call(routesOn("hands-off").audience, undefined, as(undefined))).resolves.toEqual({ audience: "maker", mode: "hands-off" });
});

/* THE ONE THAT MATTERS: an older editor's choice changes nothing, for that person or anyone else. */
test("a choice an older editor sends is not kept, and is answered with the sandbox's words", async () => {
    const routes = routesOn("hands-off");

    await expect(call(routes.setAudience, { audience: "developer" }, as("ann@example.com"))).resolves.toEqual({ audience: "maker", adopted: false });
    await expect(call(routes.setAudience, { audience: "developer", offer: true }, as("ann@example.com"))).resolves.toEqual({
        audience: "maker",
        adopted: false,
    });
    await expect(call(routes.audience, undefined, as("ann@example.com"))).resolves.toEqual({ audience: "maker", mode: "hands-off" });
});
