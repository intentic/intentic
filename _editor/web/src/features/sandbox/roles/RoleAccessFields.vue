<script setup lang="ts">
import RoleReach from "./access/RoleReach.vue";
import RoleWhere from "./access/RoleWhere.vue";

// A role's Access tab: where a conversation wearing it opens, and what it may reach. The two save differently, which is
// why they are two groups: the folder is the card's and goes with its autosave, while what it may reach is the access
// holding the card, which others may hold too, so it goes on Save (access/RoleReach.vue). Until 2026-12-19 those limits
// were changed on Access ▸ Shared access alone, so one card was edited across two pages.

const { roleId, startIn } = defineProps<{ roleId: string; startIn: string[] }>();
const emit = defineEmits<{ "update:startIn": [folders: string[]] }>();
</script>

<template>
    <div class="flex flex-col gap-6">
        <RoleWhere :role-id="roleId" :start-in="startIn" @update:start-in="(folders: string[]) => emit(`update:startIn`, folders)" />
        <!-- Keyed: an unsaved limit is this role's, never carried onto the next one opened. -->
        <RoleReach :key="roleId" :role-id="roleId" />
    </div>
</template>
