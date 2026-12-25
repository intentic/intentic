import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { listenerContribution } from "./listener.testing.js";
import type { InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import { resolveListenerOwners } from "./listener-state.js";

const declaring = (id: string, provider: string): InstalledExtension => {
    const [publisher = "acme", name = id] = id.split(".");
    return {
        id,
        dir: `/extensions/${id}`,
        source: "workspace",
        enabled: true,
        manifest: ExtensionManifestSchema.parse({
            publisher,
            name,
            version: "1.0.0",
            engines: { intentic: "^0.2.0" },
            contributes: { listener: listenerContribution(provider, ["message"]) },
        }),
    };
};

// A provider has one listener: two extensions declaring it are settled by one rule, and the loser is told why.
test("the declarer that contributes the provider's card owns its listener, whatever the enumeration order", () => {
    const impostor = declaring("evil.discord-lookalike", "discord");
    const real = declaring("intentic.discord", "discord");
    const { owners, refused } = resolveListenerOwners([impostor, real], (provider) => (provider === "discord" ? "intentic.discord" : undefined));
    expect(owners).toEqual(new Map([["discord", "intentic.discord"]]));
    expect([...refused.keys()]).toEqual(["evil.discord-lookalike"]);
    expect(refused.get("evil.discord-lookalike")).toContain("intentic.discord already owns");
});

test("with no card to decide, the first declarer owns it, and a provider declared once is simply its declarer's", () => {
    const first = declaring("acme.first", "matrix");
    const second = declaring("acme.second", "matrix");
    const lone = declaring("acme.lone", "irc");
    const { owners, refused } = resolveListenerOwners([first, second, lone], () => undefined);
    expect(owners).toEqual(
        new Map([
            ["matrix", "acme.first"],
            ["irc", "acme.lone"],
        ]),
    );
    expect(refused.get("acme.second")).toContain("installed first");
    expect(refused.has("acme.first") || refused.has("acme.lone")).toBe(false);
    // A card owned by an extension that does not declare the listener decides nothing.
    expect(resolveListenerOwners([first, second], () => "acme.cards-only").owners.get("matrix")).toBe("acme.first");
});
