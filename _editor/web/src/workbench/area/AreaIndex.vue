<!-- An area's places as the column beside the rail lists them (areaPlaces.ts): its own page pinned, then each other place,
     the open one picked. The same column on every page of the area, so moving between them never moves it. -->
<script setup lang="ts">
import { NavRail } from "@intentic/ui";
import { onMounted, ref } from "vue";
import HubRailRow from "../hub/HubRailRow.vue";
import { doorTo } from "../navigation/doors";
import type { AreaPlaces } from "./areaPlaces";

defineProps<{ places: AreaPlaces }>();

// The column mounts again with each page of the area, so its counts were on screen a frame ago: they stand still while it
// first paints (`ui-badge-still`, utilities.css), and a count that arrives after that pops in as it does on the rail.
const still = ref(true);
onMounted(() => requestAnimationFrame(() => requestAnimationFrame(() => (still.value = false))));
</script>

<template>
    <NavRail :aria-label="places.title" :groups="places.groups" :class="{ 'ui-badge-still': still }">
        <!-- Pinned, so the way back to everything at once is never scrolled out of reach. -->
        <template #pinned>
            <HubRailRow :tab="places.home" :to="doorTo(places.home.to)" :selected="places.open === places.home.slug" />
        </template>
        <template #row="{ item: place }">
            <HubRailRow :key="place.slug" :tab="place" :to="doorTo(place.to)" :selected="places.open === place.slug" />
        </template>
    </NavRail>
</template>
