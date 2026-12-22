<script setup lang="ts">
import { computed } from "vue";
import PlacesOutline from "./PlacesOutline.vue";
import PlacesView from "./PlacesView.vue";
import { useComplianceReport } from "./useCompliance";
import { usePlaceFaces } from "./usePlaceFaces";
import { useRecommends } from "./useRecommends";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// Step 2: every place this sandbox sends data to, as it is set up now. The reads are here and the drawing is
// PlacesView.vue's; unread, or before the posture says who it is drawn for, the places in use (PlacesOutline.vue).

const advanced = usePageAdvanced();
const recommends = useRecommends();
const { report, isLoading } = useComplianceReport();
const { faceOf, named } = usePlaceFaces();
const flows = computed(() => (report.value?.flows ?? []).map(named));
</script>

<template>
    <PlacesOutline v-if="isLoading || recommends === undefined" />
    <PlacesView v-else :flows :recommends :advanced :face-of="faceOf" />
</template>
