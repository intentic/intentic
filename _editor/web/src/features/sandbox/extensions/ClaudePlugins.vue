<!-- THE CLAUDE PLUGINS THIS SANDBOX HAS (2026-12-19), a type of extension: a git repository of skills, subagents, hooks
     and MCP servers the agent loads each turn. Listed with the extensions, under their own heading, rather than among the
     Connections, where they were a capability tile until then; each opens its install's page (its repository, the commit
     it is pinned to, Update and Remove), which the tile's form still draws. They have no switch: a plugin runs until it is
     removed. -->
<script setup lang="ts">
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import CatalogGrid from "../../../components/catalog/CatalogGrid.vue";
import CatalogTile from "../../../components/catalog/CatalogTile.vue";
import { here, page } from "../../../lib/routes/links";
import { kindIcon } from "../../../models/capabilities/kinds/kindIcons";

const t = useT();
const router = useRouter();

const { query, capabilities } = defineProps<{
    /** The section's search text, matched against the plugin's name and repository. */
    query: string;
    /** Everything this sandbox connected or installed (useCapabilities); only the plugins are drawn. */
    capabilities: readonly CapabilitySummary[];
}>();

// Where it comes from, the one line under its name: the repository, and its folder when it is one of several there.
const sourceOf = (config: CapabilitySummary[`config`]): string =>
    [config[`url`], config[`path`]].filter((part): part is string => typeof part === `string` && part !== ``).join(` · `);

const plugins = computed(() => {
    const needle = query.trim().toLowerCase();
    return capabilities
        .filter((capability) => capability.kind === `plugin`)
        .map((capability) => ({ id: capability.id, source: sourceOf(capability.config) }))
        .filter((plugin) => needle === `` || `${plugin.id} ${plugin.source}`.toLowerCase().includes(needle));
});

const open = (id: string): void => {
    void router.push(here(page.capabilities(`plugin`, { query: { edit: id } })));
};
</script>

<template>
    <Section v-if="plugins.length > 0" :label="t(`sandbox.claudePlugins.title`)" data-claude-plugins>
        <CatalogGrid>
            <CatalogTile
                v-for="plugin in plugins"
                :key="plugin.id"
                :data-plugin="plugin.id"
                :name="plugin.id"
                :description="plugin.source"
                :icon="kindIcon(`plugin`)"
                @click="open(plugin.id)"
            />
        </CatalogGrid>
    </Section>
</template>
