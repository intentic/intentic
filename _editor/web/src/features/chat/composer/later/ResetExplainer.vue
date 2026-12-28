<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { FIGURE, LANE } from "../../../../components/explainerAtoms";
import { bookedClock } from "../../../../models/conversations/drafts/sendLater";

// The (i) on the send menu's resets: why a message would go an hour before one rather than after it. The allowance is
// drawn over the hour between the two sends, so what is left at the reset and lost, and what is back after it, stand
// above the send that spends each. The hour is lit where the provider keeps the chat cached that long.

defineProps<{ before: number; after: number; now: number; staysWarm: boolean }>();

const t = useT();
</script>

<template>
    <InfoHint :label="t(`chat.sendLater.resetExplainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`chat.sendLater.resetExplainer.title`) }}</p>
            <figure :class="FIGURE">
                <div class="relative grid grid-cols-[3fr_2fr] gap-y-2">
                    <span class="absolute inset-y-0 left-[60%] border-l border-dashed border-line-strong" aria-hidden="true" />
                    <span :class="LANE">{{ t(`chat.sendLater.allowance`) }}</span>
                    <span class="flex items-center gap-1 pl-2" :class="LANE"><Icon name="refresh" />{{ t(`chat.sendLater.reset`) }}</span>
                    <span class="mr-2 h-2 rounded-full bg-content/10"><span class="block h-full w-1/3 rounded-full bg-success" /></span>
                    <span class="ml-2 h-2 rounded-full bg-success" />
                    <div class="relative col-span-2 h-6" aria-hidden="true">
                        <span
                            class="absolute inset-y-0 left-0 flex w-[calc(60%+2rem)] items-center justify-center gap-1 rounded-full text-2xs"
                            :class="staysWarm ? `bg-linear-to-r from-primary-500/50 to-primary-500/15 text-content` : `bg-content/8`"
                        >
                            <template v-if="staysWarm"><Icon name="sun" class="text-link" />{{ t(`chat.sendLater.resetExplainer.staysWarm`) }}</template>
                        </span>
                        <span class="absolute left-0 flex size-6 items-center justify-center rounded-full bg-primary-500 text-2xs text-fill-content"><Icon name="send" /></span>
                        <span class="absolute left-[calc(60%+0.5rem)] flex size-6 items-center justify-center rounded-full bg-primary-500 text-2xs text-fill-content">
                            <Icon name="send" />
                        </span>
                    </div>
                    <span class="flex flex-col">
                        <span class="font-medium text-content">{{ t(`chat.sendLater.before`) }}</span>
                        <span class="text-2xs text-muted">{{ t(`chat.sendLater.resetExplainer.before`) }}</span>
                        <span class="text-2xs text-subtle tabular-nums">{{ bookedClock(before, now) }}</span>
                    </span>
                    <span class="flex flex-col pl-2">
                        <span class="font-medium text-content">{{ t(`chat.sendLater.after`) }}</span>
                        <span class="text-2xs text-muted">{{ t(`chat.sendLater.resetExplainer.after`) }}</span>
                        <span class="text-2xs text-subtle tabular-nums">{{ bookedClock(after, now) }}</span>
                    </span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
