// Which extensions a profile's tool ceiling offers to name: only those whose part in a turn the `extensions` shelf
// decides (an agent plugin, or a tool server of the extension's own), and every name the ceiling already holds, so a
// switched-off or removed extension can still be unticked rather than kept unseen.
import type { ExtensionManifest } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { ceilingExtensions, givesAgents } from "./extensionCeiling";

const manifest = (name: string, contributes: ExtensionManifest[`contributes`]): ExtensionManifest => ({
    publisher: `acme`,
    name,
    version: `1.0.0`,
    engines: { intentic: `^2.0.0` },
    contributes,
});
const installed = (id: string, made: ExtensionManifest, extra: Partial<ExtensionSummary> = {}): ExtensionSummary => ({
    id,
    manifest: made,
    commit: `abc1234`,
    source: `installed`,
    enabled: true,
    ...extra,
});

const PLUGIN = manifest(`storefront`, { agent: { path: `plugin` } });
const OWN_TOOLS = manifest(`health`, { tools: {} });
const CARD_TOOLS = manifest(`mailbox`, {
    capabilities: [{ kind: `cli`, id: `imap`, catalog: { name: `Mailbox`, description: `Mail`, category: `Email` }, fields: [{ key: `host`, label: `Host` }], env: {}, skill: `SKILL.md` }],
    tools: { perCard: `imap` },
});

describe(`givesAgents`, () => {
    it(`holds for an agent plugin and for a tool server of the extension's own`, () => {
        expect(givesAgents(PLUGIN)).toBe(true);
        expect(givesAgents(OWN_TOOLS)).toBe(true);
    });

    it(`does not for tools served per card, which follow the card's credential, nor for an extension giving agents nothing`, () => {
        expect(givesAgents(CARD_TOOLS)).toBe(false);
        expect(givesAgents(manifest(`viewer`, {}))).toBe(false);
    });
});

describe(`ceilingExtensions`, () => {
    const list = [
        installed(`storefront`, PLUGIN),
        installed(`intentic.product-health`, OWN_TOOLS, { source: `builtin` }),
        installed(`acme.mailbox`, CARD_TOOLS),
        installed(`acme.notes`, manifest(`notes`, { agent: {} }), { enabled: false }),
    ];

    it(`offers each enabled extension giving agents something, by its installed id, a built-in without its publisher`, () => {
        expect(ceilingExtensions(list, undefined).map(({ id, name, publisher, absent }) => ({ id, name, publisher, absent }))).toEqual([
            { id: `storefront`, name: `storefront`, publisher: `acme`, absent: false },
            { id: `intentic.product-health`, name: `health`, publisher: undefined, absent: false },
        ]);
    });

    it(`keeps every name the ceiling holds that is not offered, switched off or not installed, marked absent`, () => {
        const offered = ceilingExtensions(list, [`acme.notes`, `gone.thing`, `storefront`, `gone.thing`]);
        expect(offered.map(({ id, name, absent }) => ({ id, name, absent }))).toEqual([
            { id: `storefront`, name: `storefront`, absent: false },
            { id: `intentic.product-health`, name: `health`, absent: false },
            { id: `acme.notes`, name: `notes`, absent: true },
            { id: `gone.thing`, name: `gone.thing`, absent: true },
        ]);
    });
});
