<!-- A side tab's glyph, on the strip, tucked into an icon or over a glance: what kind of thing the tab shows, or how that
     thing stands (a run that failed, one still going), which a selected tab's accent never paints over. -->
<script setup lang="ts">
import { toneInk } from "@intentic/ui";
import type { SideViewLabel } from "../../workbench/side/sideViews";

const { label, quiet = false } = defineProps<{
    label: SideViewLabel;
    // Muted where it has no colour of its own; else in the ink around it.
    quiet?: boolean;
}>();
</script>

<template>
    <Icon
        :name="label.icon"
        :spin="label.icon === `spinner`"
        :class="label.tone === undefined ? (label.iconClass ?? (quiet ? `text-muted` : ``)) : toneInk(label.tone)"
        :data-select-glyph="label.tone === undefined ? `` : undefined"
    />
</template>
