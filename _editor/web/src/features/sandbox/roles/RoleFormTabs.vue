<!-- The role editor's tabs, one per part of a role, under its name: drawn by the editor (RoleForm.vue) and, on the part a
     bare visit opens, by the list's outline (RolesOutline.vue). As pills they read as one more choice among the form's own. -->
<script lang="ts">
export type RoleFormSection = `identity` | `access` | `runs` | `told`;
</script>

<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const section = defineModel<RoleFormSection>({ required: true });
const t = useT();

// Order follows how someone thinks about a role: who, what it may touch, what it runs on, what it's told. Labels
// match the headings this replaced, so nothing has to be relearned.
const SECTIONS = computed(() => [
    { label: t(`sandbox.roleForm.speaks`), value: `identity` as const },
    { label: t(`sandbox.roleAccess.tab`), value: `access` as const },
    { label: t(`sandbox.roleForm.runsOn`), value: `runs` as const },
    { label: t(`sandbox.roleForm.whatTold`), value: `told` as const },
]);
</script>

<template>
    <SegmentedControl v-model="section" :options="SECTIONS" variant="underline" :aria-label="t(`sandbox.roleForm.whatToChangeAbout`)" />
</template>
