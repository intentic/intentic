<!-- The (i) of a role's repositories: a conversation works in a copy of the workspace, drawn as the folder it finds, with
     the ones left out standing outside it, since they are not there at all rather than closed to it. -->
<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { BOX, BOX_FADED, FIGURE, LANE } from "../../../../components/explainerAtoms";

const t = useT();

// Sample names, which no language translates.
const CARRIED = [`web`, `api`] as const;
const ABSENT = `video`;
</script>

<template>
    <InfoHint :label="t(`sandbox.roleRunsOn.checkout.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleRunsOn.checkout.title`) }}</p>
            <figure :class="FIGURE">
                <div class="grid grid-cols-[minmax(0,1fr)_auto] items-stretch gap-3">
                    <div class="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-card p-2">
                        <span :class="LANE" class="flex items-center gap-1"><Icon name="folder-open" />{{ t(`sandbox.roleRunsOn.checkout.itsCopy`) }}</span>
                        <div class="flex flex-wrap gap-1.5">
                            <span :class="BOX"><Icon name="lock" class="text-subtle" />{{ t(`sandbox.roleRunsOn.checkout.workspace`) }}</span>
                            <span v-for="repo in CARRIED" :key="repo" :class="BOX"><Icon name="check" class="text-accent" />{{ repo }}</span>
                        </div>
                    </div>
                    <div class="flex flex-col gap-2 p-2">
                        <span :class="LANE">{{ t(`sandbox.roleRunsOn.checkout.leftOut`) }}</span>
                        <span :class="BOX_FADED"><Icon name="minus" />{{ ABSENT }}</span>
                    </div>
                </div>
            </figure>
            <p class="m-0 flex items-center gap-2 text-muted"><Icon name="eye-slash" class="shrink-0 text-subtle" />{{ t(`sandbox.roleRunsOn.checkout.absent`) }}</p>
        </div>
    </InfoHint>
</template>
