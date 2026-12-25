<!-- Which repositories are in a role's checkout, as one row: the answer as its title, what that comes to under it, and the
     press that opens the one place to choose (RoleRepositoryPicker.vue). Narrowed, each repository is a chip, lit while it
     is in and dashed while it is left out, so a tick made in the picker shows here as it is made. -->
<script setup lang="ts">
import { ResponsiveOverlay, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, shallowRef, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import GrantChips from "../../../../components/GrantChips.vue";
import ValuePress from "../../../../components/pick/ValuePress.vue";
import { useRepos } from "../../../../models/workspace/tree/useRepos";
import { repositoryChips, splitRepositories } from "./repositoryChoice";
import RoleCheckoutExplainer from "./RoleCheckoutExplainer.vue";
import RoleRepositoryPicker from "./RoleRepositoryPicker.vue";

const t = useT();

/** The repositories its conversations carry; undefined for every one. */
const carried = defineModel<string[] | undefined>({ required: true });

// Every repository of the sandbox, whichever project is open: a role is worn in all of them.
const { all: repos, known } = useRepos();

// Until the list is read, the ones the role names are all there is to say, and nothing is chosen from it.
const listed = computed(() => (known.value ? repos.value : (carried.value ?? [])));
const split = computed(() => splitRepositories(listed.value, carried.value));
const narrowed = computed(() => (carried.value === undefined || split.value.held.length === 0 ? undefined : repositoryChips(split.value)));

const title = computed(() => {
    if (carried.value === undefined) {
        return t(`sandbox.roleForm.everyRepository`);
    }
    if (split.value.held.length === 0) {
        return t(`sandbox.roleRunsOn.noRepositories`);
    }
    return known.value
        ? t(`sandbox.roleRunsOn.someRepositories`, { held: split.value.held.length, count: repos.value.length }, repos.value.length)
        : t(`sandbox.roleRunsOn.theseRepositories`);
});
const description = computed(() => {
    if (carried.value !== undefined) {
        return split.value.held.length === 0 ? t(`sandbox.roleRunsOn.onlyWorkspace`) : undefined;
    }
    if (!known.value) {
        return undefined;
    }
    return repos.value.length === 0 ? t(`sandbox.roleRunsOn.noneYet`) : t(`sandbox.roleRunsOn.andLater`, { count: repos.value.length }, repos.value.length);
});

const anchor = shallowRef<HTMLElement>();
const toggle = (press: HTMLElement): void => {
    anchor.value = anchor.value === undefined ? press : undefined;
};
const setOpen = (open: boolean): void => {
    if (!open) {
        anchor.value = undefined;
    }
};

// The Disk card's link about a large checkout names this group (`?repositories=true`), which may be under the fold.
const route = useRoute();
const group = useTemplateRef<HTMLElement>(`group`);
onMounted(() => {
    if (route.query[`repositories`] === `true`) {
        group.value?.scrollIntoView?.({ block: `nearest` });
    }
});
</script>

<template>
    <div ref="group" class="scroll-my-6">
        <RowGroup data-setting="role-repositories" :label="t(`sandbox.roleForm.carries`)">
            <template #info><RoleCheckoutExplainer /></template>
            <Row icon="git-branch" :title="title" :description="description" indent>
                <template #control>
                    <ValuePress :open="anchor !== undefined" :disabled="!known" :aria-label="`${t(`sandbox.roleForm.carries`)}: ${title}`" @press="toggle">{{
                        t(`sandbox.roleRunsOn.choose`)
                    }}</ValuePress>
                </template>
                <template v-if="narrowed !== undefined" #below>
                    <GrantChips :chips="narrowed.chips" data-role-repositories>
                        <li v-if="narrowed.moreHeld > 0" class="inline-flex h-7 items-center px-1 text-xs text-content">{{
                            t(`sandbox.roleRunsOn.moreIn`, { count: narrowed.moreHeld }, narrowed.moreHeld)
                        }}</li>
                        <li v-if="narrowed.moreLeft > 0" class="inline-flex h-7 items-center px-1 text-xs text-subtle">{{
                            t(`sandbox.roleRunsOn.moreOut`, { count: narrowed.moreLeft }, narrowed.moreLeft)
                        }}</li>
                    </GrantChips>
                </template>
            </Row>
        </RowGroup>
        <ResponsiveOverlay
            :model-value="anchor !== undefined"
            :anchor="anchor"
            :header="t(`sandbox.roleForm.carries`)"
            side="bottom"
            cross="end"
            @update:model-value="setOpen"
        >
            <RoleRepositoryPicker v-model="carried" :repos="listed" />
        </ResponsiveOverlay>
    </div>
</template>
