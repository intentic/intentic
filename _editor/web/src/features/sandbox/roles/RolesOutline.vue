<!-- Roles before the list has been read, until it has been seen once: what a sandbox with roles of its own shows, the
     new-chats switch above the grid, then the grid under its real header, the two built-ins drawn for real (they are the
     same in every sandbox), two cards of its own, and the first one's editor, which a bare visit opens. Inert: a
     placeholder answers nothing, and a press on a built-in or on Add here would act on a list not read yet. Drawn by the
     list's own wait (SandboxRoles.vue) and by the wait for the page's code (SandboxHub.vue), so the two cannot differ. -->
<script setup lang="ts">
import type { BuiltInRoleId, Role } from "@intentic/sandbox-contract/schemas/roles";
import { basePx, Button, Icon, Row, RowGroup, RowNote, Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useId } from "vue";
import { builtInRoleView, builtInRoleViews } from "../../../models/sandbox/roles/builtInRoles";
import RoleFormTabs from "./RoleFormTabs.vue";
import RoleSelector from "./RoleSelector.vue";
import RolesExplainer from "./RolesExplainer.vue";
import SentenceExplainer from "./speaks/SentenceExplainer.vue";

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
            <div class="flex flex-wrap gap-1 max-md:grid max-md:grid-cols-3">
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
                <span class="mx-1 my-3 border-l border-line max-md:hidden" aria-hidden="true" />
                <span
                    v-for="width in [`w-20`, `w-16`]"
                    :key="width"
                    class="flex h-24 w-28 max-w-full flex-col items-center justify-center gap-2 px-1 py-1.5"
                    aria-hidden="true"
                >
                    <span class="skeleton block size-12 rounded-lg" />
                    <span class="flex min-h-[2.5em] items-start text-xs leading-tight"><span class="skeleton mt-0.5 block h-2.5" :class="width" /></span>
                </span>
            </div>
            <!-- The open role's editor (SandboxRoles.vue, RoleForm.vue) on the part a bare visit opens: its tabs and its two
                 groups' heads drawn for real, the name, the line and the accounts as bars. -->
            <div class="mt-4 flex flex-col gap-3" aria-hidden="true">
                <!-- The name's own line, the hairline <InlineRename> keeps clear above and below it included. -->
                <span class="box-content flex h-[1lh] items-center border-y border-transparent text-base"><span class="skeleton block h-4 w-44" /></span>
                <div class="flex flex-col gap-6">
                    <RoleFormTabs model-value="identity" />
                    <RowGroup :label="t(`sandbox.roleForm.what`)">
                        <template #info><SentenceExplainer /></template>
                        <RowNote variant="block">
                            <!-- Two lines at the sentence's own size and leading (speaks/RoleSentence.vue). -->
                            <span class="-my-0.5 block text-sm leading-[1.7]">
                                <span v-for="width in [`w-11/12`, `w-3/5`]" :key="width" class="flex h-[1lh] items-center"><span class="skeleton block h-3" :class="width" /></span>
                            </span>
                        </RowNote>
                    </RowGroup>
                    <RowGroup :label="t(`sandbox.roleForm.speaksThrough`)">
                        <template #actions>
                            <Button :label="t(`sandbox.roleIdentity.add`)" size="small" tier="boring">
                                <template #icon><Icon name="plus" /></template>
                            </Button>
                        </template>
                        <Row v-for="width in [`w-28`, `w-20`]" :key="width" lead="face">
                            <template #lead="{ mark }"><span class="skeleton block shrink-0 rounded-lg" :style="{ width: basePx(mark), height: basePx(mark) }" /></template>
                            <template #title><span class="flex h-[1lh] items-center"><span class="skeleton block h-3" :class="width" /></span></template>
                            <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-24" /></span></template>
                        </Row>
                    </RowGroup>
                </div>
            </div>
        </Section>
    </div>
</template>
