// Pins the catalog's slices: which rail rows exist and what they count, at Simple and Advanced, the slice an unknown key
// falls back to, which tiles a slice and a filter leave on the grid, and the sentence the page describes each slice with.
import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityCatalogEntry, CapabilityCategory } from "@intentic/capability-catalog";
import { entryHaystack } from "../../../models/capabilities/tiles";
import { ALL, activeScopeOf, CONNECTED, type CatalogTile, catalogTiles, MACHINES, matching, RECOMMENDED, railScopes, tilesInScope } from "./slices";

// Connector tiles as an extension contributes them: `provider` pins each tile's own id, which is what joins a
// connection to the tile that made it.
const entry = (id: string, name: string, category: CapabilityCategory): CapabilityCatalogEntry => ({
    id,
    name,
    kind: `cli`,
    category,
    description: `${name} as agent tools.`,
    fields: [{ key: `provider`, label: ``, value: id }],
});
const connection = (id: string, provider: string): CapabilitySummary => ({
    id,
    kind: `cli`,
    status: { state: `active` },
    config: { provider },
    secrets: [],
});
const asked = (tile: string): CapabilityRecommendation => ({
    entry: tile,
    evidence: `api/.gitlab-ci.yml`,
    reason: `your code asks for it`,
    prefill: {},
});

const GITHUB = entry(`github`, `GitHub`, `code`);
const GITLAB = entry(`gitlab`, `GitLab`, `code`);
const SENTRY = entry(`sentry`, `Sentry`, `observability`);
const POSTGRES = entry(`postgres`, `Postgres`, `data`);

// Two GitHub accounts, a recommended GitLab, and two tiles nobody touched.
const tiles = catalogTiles([GITHUB, GITLAB, SENTRY, POSTGRES], [connection(`github`, `github`), connection(`github-ada`, `github`)], (tile) =>
    tile === `gitlab` ? asked(`gitlab`) : undefined,
);
const ids = (subset: readonly CatalogTile[]): string[] => subset.map((tile) => tile.entry.id);

describe(`the catalog's tiles`, () => {
    // 2026-12-19: an extension or a Claude plugin installed from git is an extension, which Sandbox ▸ Extensions lists.
    it(`leave out the git installs, listed with the extensions`, () => {
        const install = (kind: `extension` | `plugin`): CapabilityCatalogEntry => ({
            id: kind,
            name: kind,
            kind,
            category: `extend`,
            description: ``,
            fields: [],
        });
        expect(ids(catalogTiles([GITHUB, install(`extension`), install(`plugin`)], [], () => undefined))).toEqual([`github`]);
    });
});

describe(`the rail`, () => {
    // Simple narrows what there is to add, never what is there: a connected MCP server still counts under Connected.
    it(`leaves the Custom category to Advanced, and still counts its connections`, () => {
        const mcp = entry(`mcp`, `MCP server`, `extend`);
        const custom = catalogTiles([GITHUB, mcp], [connection(`mine`, `mcp`)], () => undefined);

        expect(railScopes(custom).categories.map((scope) => scope.key)).toEqual([`code`, `extend`]);
        const simple = railScopes(custom, { advanced: false });
        expect(simple.categories.map((scope) => scope.key)).toEqual([`code`]);
        expect(simple.all.total).toBe(1);
        expect(simple.pinned).toEqual([{ key: CONNECTED, label: `Connected`, icon: `check-circle`, total: 1, connected: 1, tiles: 1 }]);
    });

    it(`lands no slice, an unknown or an emptied one on All even while anything is connected`, () => {
        const scopes = railScopes(tiles, { machines: { count: 2 } });

        expect(activeScopeOf(scopes, `data`).key).toBe(`data`);
        expect(activeScopeOf(scopes, ALL)).toBe(scopes.all);
        expect(activeScopeOf(scopes, CONNECTED).key).toBe(CONNECTED);
        expect(activeScopeOf(scopes, ``).key).toBe(ALL);
        expect(activeScopeOf(scopes, `no-such-slice`).key).toBe(ALL);
        // The Devices board has an address of its own, never a slice of this one.
        expect(activeScopeOf(scopes, MACHINES).key).toBe(ALL);
        // Connected once nothing is connected: the row is gone, and so is the slice.
        expect(activeScopeOf(railScopes(catalogTiles([GITHUB], [], () => undefined)), CONNECTED).key).toBe(ALL);
    });
});

describe(`the grid`, () => {
    it(`covers every tile, the connected ones, the recommended ones, or one category`, () => {
        expect(tilesInScope(tiles, ALL)).toBe(tiles);
        expect(ids(tilesInScope(tiles, CONNECTED))).toEqual([`github`]);
        expect(ids(tilesInScope(tiles, RECOMMENDED))).toEqual([`gitlab`]);
        expect(ids(tilesInScope(tiles, `code`))).toEqual([`github`, `gitlab`]);
    });

    it(`filters by the words a tile is known by, trimmed and case-blind, and keeps everything for an empty filter`, () => {
        const haystack = (tile: CatalogTile): string => entryHaystack(tile.entry);

        expect(matching(tiles, `  `, haystack)).toBe(tiles);
        expect(ids(matching(tiles, ` GIT `, haystack))).toEqual([`github`, `gitlab`]);
        expect(ids(matching(tiles, `cli`, haystack))).toEqual([`github`, `gitlab`, `sentry`, `postgres`]);
        expect(matching(tiles, `stripe`, haystack)).toEqual([]);
    });
});
