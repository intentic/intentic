<!-- The (i) beside what to copy: the two sandboxes, what goes across once, and that each goes its own way after. -->
<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, FIGURE, LANE } from "../../../components/explainerAtoms";

const { from } = defineProps<{ from: string }>();

const t = useT();
</script>

<template>
    <InfoHint :label="t(`sandbox.copy.explain.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.copy.explain.title`) }}</p>
            <figure :class="FIGURE">
                <span :class="LANE">{{ t(`sandbox.copy.explain.now`) }}</span>
                <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span :class="BOX" class="min-w-0"
                        ><Icon name="box" /><span class="truncate">{{ from }}</span></span
                    >
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="BOX"><Icon name="box" />{{ t(`shared.thisSandbox`) }}</span>
                </span>
                <span :class="LANE">{{ t(`sandbox.copy.explain.later`) }}</span>
                <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span :class="BOX" class="min-w-0"
                        ><Icon name="pencil" /><span class="truncate">{{ from }}</span></span
                    >
                    <Icon name="link-broken" :class="ARROW" />
                    <span :class="BOX_FADED"><Icon name="box" />{{ t(`shared.thisSandbox`) }}</span>
                </span>
            </figure>
            <p class="m-0 text-muted">{{ t(`sandbox.copy.explain.apart`) }}</p>
        </div>
    </InfoHint>
</template>
