<!-- What most of a lane's cards run on, beside the lane's name (laneUsual.ts): a card under it says a model or a login only
     where its own differs. It gives way as a card's facts line does (factCuts.ts), the model down to its mark first. -->
<script setup lang="ts">
import type { Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { shortModelLabel } from "../../../models/providers/shortModelLabel";
import ModelMark from "../../../parts/providers/ModelMark.vue";
import CardLogin from "./cards/face/CardLogin.vue";
import CutFact from "./cards/face/CutFact.vue";
import { createFactCuts, useFactFit } from "./cards/face/factCuts";
import type { LaneUsual } from "./session/laneUsual";

const { usual } = defineProps<{ usual: LaneUsual }>();

const t = useT();
const cuts = createFactCuts();
useFactFit(useTemplateRef<HTMLElement>(`line`), cuts);

const tip = computed((): Tip => {
    const { model, login } = usual;
    return {
        title: t(`agents.laneUsual.title`),
        rows: [
            { label: t(`shared.model`), value: model?.label ?? `` },
            { label: login?.badge.hint.title ?? t(`shared.account`), value: login?.badge.hint.rows?.[0]?.value ?? login?.badge.label ?? `` },
        ],
    };
});
</script>

<template>
    <span class="ml-1 min-w-0 flex-1 basis-0" data-lane-usual>
        <span ref="line" class="relative flex w-fit max-w-full min-w-0 items-center gap-x-3 overflow-hidden whitespace-nowrap text-2xs text-subtle" v-tooltip.bottom="tip">
            <span class="sr-only">{{ t(`agents.laneUsual.title`) }}</span>
            <CutFact v-if="usual.model !== undefined" step="model" :cuts="cuts" class="flex shrink-0 items-center">
                <span class="max-w-40 truncate">{{ shortModelLabel(usual.model.label) }}</span>
                <template #short><ModelMark :provider="usual.model.provider" :model="usual.model.model" :label="usual.model.label" /></template>
            </CutFact>
            <CardLogin v-if="usual.login !== undefined" :account="usual.login.badge" :cuts="cuts" />
        </span>
    </span>
</template>
