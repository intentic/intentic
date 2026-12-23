import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";

// The Claude plugins among what a sandbox connected or installed, as the list draws them: each by name, with the
// repository it comes from (and its folder there) as its line. Counted by the search as well, which says "nothing
// matches" only when none of them does either.

export interface PluginTile {
    readonly id: string;
    readonly source: string;
}

const sourceOf = (config: CapabilitySummary[`config`]): string =>
    [config[`url`], config[`path`]].filter((part): part is string => typeof part === `string` && part !== ``).join(` · `);

export const pluginTiles = (capabilities: readonly CapabilitySummary[], query: string): readonly PluginTile[] => {
    const needle = query.trim().toLowerCase();
    return capabilities
        .filter((capability) => capability.kind === `plugin`)
        .map((capability) => ({ id: capability.id, source: sourceOf(capability.config) }))
        .filter((plugin) => needle === `` || `${plugin.id} ${plugin.source}`.toLowerCase().includes(needle));
};
