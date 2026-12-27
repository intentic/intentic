<!-- What the reader has in their other sandboxes and not in this one, as Get apps' first shelf: each comes with its sign-in,
     so it stands before the same program to be set up anew. -->
<script setup lang="ts">
import { Section, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import CatalogGrid from "../../../components/catalog/CatalogGrid.vue";
import CatalogTile from "../../../components/catalog/CatalogTile.vue";
import AppMark from "./AppMark.vue";
import { type AppThere, copyAppLink } from "./appsElsewhere";

const { apps, searching } = defineProps<{ apps: readonly AppThere[]; searching: boolean }>();

const t = useT();

// Two rows of a wide page: the shelf offers, and the catalog under it is what the page is for.
const SHOWN = 6;
const all = ref(false);
const shown = computed(() => (all.value || searching || apps.length <= SHOWN + 1 ? apps : apps.slice(0, SHOWN)));
</script>

<template>
    <Section :label="t(`run.apps.elsewhere`)" data-apps-elsewhere>
        <CatalogGrid>
            <CatalogTile
                v-for="there in shown"
                :key="`${there.from.id}/${there.app.key}`"
                :name="there.app.name"
                :description="t(`run.apps.inSandbox`, { name: there.from.name })"
                :to="copyAppLink(there)"
            >
                <template #mark><AppMark flush class="border-r border-line" :mark="there.app.mark" :name="there.app.name" :size="44" /></template>
            </CatalogTile>
        </CatalogGrid>
        <button v-if="shown.length < apps.length" type="button" class="mt-2" :class="ui.textButton()" @click="all = true">
            {{ t(`run.apps.elsewhereAll`, { count: apps.length }) }}
        </button>
    </Section>
</template>
