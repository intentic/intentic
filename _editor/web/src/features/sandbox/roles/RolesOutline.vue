<!-- Roles before the list has been read, until it has been seen once: what a sandbox with roles of its own shows, the
     new-chats switch above the grid, then the grid under its real header, the two built-ins drawn for real (they are the
     same in every sandbox), two cards of its own, and the first one's editor, which a bare visit opens. Inert: a
     placeholder answers nothing, and a press on a built-in or on Add here would act on a list not read yet. Drawn by the
     list's own wait (SandboxRoles.vue) and by the wait for the page's code (SandboxHub.vue), so the two cannot differ. -->
<script setup lang="ts">
import type { BuiltInRoleId, Role } from "@intentic/sandbox-contract/schemas/roles";
import { Button, Icon, Row, RowGroup, Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useId } from "vue";
import { builtInRoleView, builtInRoleViews } from "../../../models/sandbox/roles/builtInRoles";
import RoleFormTabs from "./RoleFormTabs.vue";
import RoleSelector from "./RoleSelector.vue";
import RolesExplainer from "./RolesExplainer.vue";

const t = useT();
const builtIns = builtInRoleViews();
const builtInCard = (id: BuiltInRoleId): Role => ({ id, label: builtInRoleView(id).label, capabilities: [] });
// The editor the tiles would control is not drawn yet; the id keeps the tiles' own markup.
const detailsId = useId();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxRoles.readingSandboxsRoles`)" class="flex flex-col gap-6">
        <RowGroup :label="t(`sandbox.sandboxRoles.newChats`)">
            <Row icon="users" :title="t(`sandbox.sandboxRoles.matchNewChatsTo`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-64 max-w-full" /></span></template>
                <template #control><span class="skeleton block h-5 w-9 rounded-full" /></template>
            </Row>
        </RowGroup>
        <Section :label="t(`sandbox.sandboxRoles.roles`)" inert>
            <template #info><RolesExplainer /></template>
            <template #actions>
                <Button :label="t(`sandbox.sandboxRoles.addRole`)" size="small" tier="boring">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>
            <div class="flex flex-wrap gap-1">
                <RoleSelector
                    v-for="builtIn in builtIns"
                    :key="builtIn.id"
                    :role="builtInCard(builtIn.id)"
                    :built-in="builtIn"
                    :selected="false"
                    :controls="detailsId"
                    :signed-in="true"
                    :saving="false"
                />
                <span class="mx-1 my-3 border-l border-line" aria-hidden="true" />
                <span
                    v-for="width in [`w-20`, `w-16`]"
                    :key="width"
                    class="flex h-24 w-28 flex-col items-center justify-center gap-2 px-1 py-1.5"
                    aria-hidden="true"
                >
                    <span class="skeleton block size-12 rounded-lg" />
                    <span class="flex min-h-[2.5em] items-start text-xs leading-tight"><span class="skeleton mt-0.5 block h-2.5" :class="width" /></span>
                </span>
            </div>
            <!-- The open role's editor (SandboxRoles.vue, RoleForm.vue) on the part a bare visit opens: its tabs and its two
                 fields' names and hint drawn for real, the name, the line and the accounts as bars. -->
            <div class="mt-4 flex flex-col gap-3 rounded-xl bg-card p-4 shadow-sm" aria-hidden="true">
                <span class="flex h-[1lh] items-center text-base"><span class="skeleton block h-4 w-44" /></span>
                <div class="flex max-w-4xl flex-col gap-6">
                    <RoleFormTabs model-value="identity" />
                    <div class="ui-field">
                        <span class="ui-field-label">{{ t(`sandbox.roleForm.what`) }}</span>
                        <span class="skeleton block h-9 w-full max-w-xl rounded-md" />
                        <span class="text-xs text-subtle">{{ t(`sandbox.roleForm.oneLineNewChat`) }}</span>
                    </div>
                    <div class="ui-field">
                        <span class="ui-field-label">{{ t(`sandbox.roleForm.speaksThrough`) }}</span>
                        <span class="flex flex-wrap items-center gap-1.5"><span v-for="width in [`w-32`, `w-24`]" :key="width" class="skeleton block h-7 rounded-full" :class="width" /></span>
                    </div>
                </div>
            </div>
        </Section>
    </div>
</template>
