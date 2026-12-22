<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { KEEP_WARM_RESERVE_PERCENT } from "@intentic/sandbox-contract/schemas/keep-warm";
import { formatTokens } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { refreshMinutes } from "../../models/fleet/promptCache";
import { BOX, FIGURE, LANE } from "../../components/explainerAtoms";

// The (i) on the keep-warm panel: why anyone would keep a chat warm, as the next message's price twice (read from the
// cache, or sent again: about a tenth to one, the bars' own proportion), then what the panel's embers are, and the
// three things that end a hold before its time, each as the thing itself.

defineProps<{ ttlMs: number; tokens: number | undefined }>();

const t = useT();
const limit = 100 - KEEP_WARM_RESERVE_PERCENT;
</script>

<template>
    <InfoHint :label="t(`agents.keepWarm.explainer.label`)">
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`agents.keepWarm.explainer.title`) }}</p>
            <figure :class="FIGURE">
                <div class="flex items-baseline justify-between gap-2">
                    <span :class="LANE">{{ t(`agents.keepWarm.explainer.nextMessage`) }}</span>
                    <span v-if="tokens !== undefined" class="text-2xs tabular-nums text-subtle">{{
                        t(`agents.promptCache.tokens`, { tokens: formatTokens(tokens) })
                    }}</span>
                </div>
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
                    <Icon name="sun" class="text-sm text-link" />
                    <span class="h-2.5 w-[10%] rounded-full bg-primary-500" />
                    <Icon name="moon" class="text-sm text-subtle" />
                    <span class="h-2.5 rounded-full bg-content/25" />
                </div>
            </figure>
            <div class="flex items-center gap-2 text-2xs text-muted">
                <span class="flex w-3.5 shrink-0 justify-center"><span class="size-1.5 rounded-full bg-link" /></span>
                {{ t(`agents.keepWarm.explainer.refresh`, { minutes: refreshMinutes(ttlMs) }) }}
            </div>
            <div class="flex flex-col gap-1.5">
                <span :class="LANE">{{ t(`agents.keepWarm.explainer.endsEarly`) }}</span>
                <div class="flex flex-wrap gap-1.5">
                    <span :class="BOX"><Icon name="comments" />{{ t(`agents.keepWarm.explainer.newMessage`) }}</span>
                    <span :class="BOX"><Icon name="usage" />{{ t(`agents.keepWarm.explainer.limit`, { percent: limit }) }}</span>
                    <span :class="BOX"><Icon name="pencil" />{{ t(`agents.promptCache.endedShort.changed`) }}</span>
                </div>
            </div>
        </div>
    </InfoHint>
</template>
