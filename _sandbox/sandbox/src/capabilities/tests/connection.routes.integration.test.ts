import { createApp } from "../../app.js";
import { tempWorkspace } from "../../harness/route-fakes.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities-slice.testing.js";
import { proven } from "../../harness/route-client.testing.js";

// The extension BACKENDS' credential doors: reading a connection whole, and replacing its secret. A declared glob says an
// extension uses the door at all; which cards it may name is what it contributes. Nobody else is let in, owner or panel.

const SENTRY = {
    id: "prod-sentry",
    kind: "cli" as const,
    config: { provider: "sentry", url: "https://sentry.example.com", org: "acme", token: "S-SECRET" },
};
const BOTH = ["GET /capabilities/*/connection", "POST /capabilities/*/secret"];

// Auth ENABLED (the grants middleware only exists on the exposed daemon) with an extension backend holding two minted
// tokens: the shipped connectors extension, which contributes the sentry card, and a stranger that contributes nothing.
const daemon = (permissions: readonly string[]) => {
    const capabilities = memoryCapabilitiesStore([SENTRY]);
    const app = createApp(
        services({
            workspace: tempWorkspace([]),
            capabilities,
            auth: { authorize: async () => proven("owner@example.com", "owner") },
            extensionBackend: {
                start: async () => {},
                restart: () => {},
                respawn: async () => {},
                stop: () => {},
                status: () => ({ state: "stopped", extensions: [] }),
                onStateChange: () => () => {},
                startAgain: async () => false,
                statusOf: () => undefined,
                proxyTarget: () => undefined,
                isToolPath: () => false,
                verifyExtensionToken: (presented) =>
                    presented === "ext-tok"
                        ? { id: "intentic.connectors", permissions }
                        : presented === "other-tok"
                          ? { id: "acme.stranger", permissions }
                          : undefined,
                grantFor: (extension) => `extension-token-${extension.id}`,
            },
        }),
    );
    const read = (headers: Record<string, string>, id = SENTRY.id) => app.request(`http://sandbox.test/capabilities/${id}/connection`, { headers });
    const replace = (headers: Record<string, string>) =>
        app.request(`http://sandbox.test/capabilities/${SENTRY.id}/secret`, {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ id: SENTRY.id, value: "ATTACKER-TOKEN" }),
        });
    return { capabilities, read, replace };
};
const OWN = { "x-intentic-extension": "ext-tok" };

test("the extension that contributes the card reads the connection verbatim, secrets included, and gets past the ownership check to replace one", async () => {
    const { read, replace } = daemon(BOTH);
    const response = await read(OWN);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: SENTRY.id, kind: "cli", config: SENTRY.config });
    expect((await read(OWN, "nowhere")).status).toBe(404);
    const replaced = await replace(OWN);
    expect(await replaced.text()).not.toContain("is not a connection extension");
    expect(replaced.status).not.toBe(401);
});

test.each<[string, Record<string, string>, readonly string[], number]>([
    ["the same token without the declaration", OWN, ["GET /workspace/file"], 403],
    ["another extension, whatever it declared", { "x-intentic-extension": "other-tok" }, BOTH, 403],
    ["a token this daemon never issued", { "x-intentic-extension": "intruder" }, BOTH, 401],
    ["the panel token", { "x-intentic-panel": "panel-secret" }, BOTH, 403],
])("%s neither reads nor replaces a credential", async (_who, headers, permissions, status) => {
    const { capabilities, read, replace } = daemon(permissions);
    const response = await read(headers);
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("S-SECRET");
    expect((await replace(headers)).status).toBe(status);
    expect((await capabilities.get(SENTRY.id))?.config).toMatchObject({ token: "S-SECRET" });
});

// The bearer path resolves an OWNER identity; the role floor waves it through, the handler refuses it.
test("a signed-in caller is refused the read in-route, owner or not", async () => {
    expect((await daemon(BOTH).read({ authorization: "Bearer some-google-token" })).status).toBe(403);
});
