<!-- The devices that can be added, a tile each in the shape of the board's own (DeviceTile.vue): what the Add dialog opens
     on, and what a board with nothing on it yet shows in place of its computers. A press is the whole choice. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { BrandMark } from "@intentic/ui";
import { entryName } from "../../../../models/capabilities/catalogCopy";
import { entryMark } from "../../../../models/capabilities/tiles";

defineProps<{ kinds: readonly CapabilityCatalogEntry[] }>();
const emit = defineEmits<{ pick: [entry: CapabilityCatalogEntry] }>();
</script>

<template>
    <ul class="grid grid-cols-1 gap-3 sm:grid-cols-2" data-device-kinds>
        <li v-for="entry in kinds" :key="entry.id">
            <button
                type="button"
                class="ui-card ui-card-press flex h-full min-h-17 w-full min-w-0 items-center gap-3.5 rounded-xl px-4 py-3 text-left"
                :data-device-kind="entry.id"
                @click="emit(`pick`, entry)"
            >
                <BrandMark :size="40" :name="entryName(entry)" v-bind="entryMark(entry)" />
                <span class="min-w-0 flex-1 truncate text-base font-medium leading-6 text-content">{{ entryName(entry) }}</span>
                <Icon name="chevron-right" class="shrink-0 text-xs text-subtle" aria-hidden="true" />
            </button>
        </li>
    </ul>
</template>
