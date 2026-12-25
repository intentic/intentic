<!-- The (i) beside What it's for: a new chat's first message finding, of two roles, the one whose line its work reads like. -->
<script setup lang="ts">
import { Icon, InfoHint, RoleFace } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { AREA_GOOD, FIGURE, LANE } from "../../../../components/explainerAtoms";

const t = useT();

// The Roles explainer's own sample, and one more for it to win over: the picture is the choice, which takes two.
const ROLES = computed(() => [
    { id: `writer`, label: t(`sandbox.sandboxRoles.explainer.sampleName`), line: t(`sandbox.sandboxRoles.explainer.sampleBrief`), found: true },
    { id: `developer`, label: t(`sandbox.roleIdentity.explainer.other`), line: t(`sandbox.roleIdentity.explainer.otherLine`), found: false },
]);
</script>

<template>
    <InfoHint :label="t(`sandbox.roleIdentity.explainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleIdentity.explainer.title`) }}</p>
            <figure :class="FIGURE">
                <span :class="LANE">{{ t(`sandbox.roleIdentity.explainer.chat`) }}</span>
                <span class="self-end rounded-xl rounded-br-sm bg-content/8 px-3 py-1.5 text-xs text-content">{{ t(`sandbox.roleIdentity.explainer.message`) }}</span>
                <Icon name="arrow-down" class="self-center text-2xs text-subtle" />
                <div
                    v-for="role in ROLES"
                    :key="role.id"
                    class="flex items-center gap-2.5 rounded-lg p-2"
                    :class="role.found ? AREA_GOOD : `border border-dashed border-line opacity-60`"
                >
                    <!-- By its id, so the mark is the same in every language; the name beside it says who it is. -->
                    <RoleFace :role="{ id: role.id }" :size="28" aria-hidden="true" />
                    <span class="flex min-w-0 flex-1 flex-col">
                        <span class="text-xs font-medium text-content">{{ role.label }}</span>
                        <span class="text-2xs italic leading-snug text-muted">{{ role.line }}</span>
                    </span>
                    <Icon v-if="role.found" name="check" class="shrink-0 text-success" />
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
