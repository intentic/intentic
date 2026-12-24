// Pins what the form's effects panel and the grid's badges read: the contribution a config names through its kind's
// discriminator, the live answers (a typed name, a cloned URL) the panel follows, and the three consequences badged.
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry, contributionEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution, ExtensionManifest } from "@intentic/extension-manifest";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import { formEffects, tileBadges } from "./effects";

// A connector with a credential and a client binary to bake in: the two facts only its contribution knows.
const POSTGRES: CapabilityContribution = {
    id: `postgres`,
    kind: `cli`,
    catalog: { name: `Postgres`, category: `data`, description: `Query your database.` },
    fields: [
        { key: `url`, label: `Connection URL` },
        { key: `password`, label: `Password`, secret: true },
    ],
    env: { PGURL: `\${url}` },
    skill: `skills/postgres/SKILL.md`,
    fragment: `RUN apt-get install -y postgresql-client`,
};
const postgres = contributionEntry(POSTGRES);
const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;

const contributionOf = (kind: CapabilityKind, id: string): CapabilityContribution | undefined =>
    kind === POSTGRES.kind && id === POSTGRES.id ? POSTGRES : undefined;

describe(`the form's effects panel`, () => {
    // The card says nothing about tools; its extension's `tools.perCard` does, so the panel reads the manifest too.
    it(`shows the MCP server a card gets from its extension's tools`, () => {
        const manifestOf = (kind: CapabilityKind, id: string): ExtensionManifest | undefined =>
            kind === `cli` && id === `postgres`
                ? { publisher: `acme`, name: `db`, version: `1.0.0`, engines: { intentic: `^2.20.0` }, server: `dist/server.js`, contributes: { capabilities: [POSTGRES], tools: { perCard: `postgres` } } }
                : undefined;
        expect(formEffects(postgres, { url: `postgres://db` }, `shop-db`, contributionOf, manifestOf)).toEqual([
            { kind: `skill`, name: `shop-db` },
            { kind: `secret`, exposure: `agent-env` },
            { kind: `image` },
            { kind: `mcp` },
        ]);
    });
});

describe(`the grid's badges`, () => {
    it(`badge only an image, a runtime privilege or trusted code, from the tile's defaults`, () => {
        expect(tileBadges(postgres, contributionOf)).toEqual([{ kind: `image` }]);
        expect(tileBadges(catalogEntry(`docker`), contributionOf)).toEqual([{ kind: `image` }, { kind: `runtime`, level: `privileged` }]);
        expect(tileBadges(catalogEntry(`extension`), contributionOf)).toEqual([{ kind: `trusted-code` }]);
        expect(tileBadges(catalogEntry(`ssh`), contributionOf)).toEqual([]);
    });
});
