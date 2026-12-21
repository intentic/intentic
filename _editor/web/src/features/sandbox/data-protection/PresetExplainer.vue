<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside the public-office preset: the group in miniature, as the reader is about to use it. Its header with the
// Apply button, three of the preset's real changes under it (preset.ts: conversations to 90 days, the audit trail to 730,
// product analytics off), and the button counting what is ticked. Recommended, each starts ticked and the pointer has
// unticked one; on offer, each starts unticked and the pointer has ticked one. The values are samples of what this
// sandbox might be offered, which the caption says.

const { recommends, name } = defineProps<{ recommends: boolean; name: string }>();

const t = useT();

const LINES = computed(() => [
    {
        key: `transcripts`,
        label: t(`sandbox.dataProtection.presetItem.retentionTranscriptDays`),
        from: t(`sandbox.dataProtection.value.forever`),
        to: t(`sandbox.dataProtection.value.days`, { n: 90 }, 90),
        ticked: recommends,
        pointed: false,
    },
    {
        key: `audit`,
        label: t(`sandbox.dataProtection.presetItem.auditRetentionDays`),
        from: t(`sandbox.dataProtection.value.days`, { n: 365 }, 365),
        to: t(`sandbox.dataProtection.value.days`, { n: 730 }, 730),
        ticked: true,
        pointed: !recommends,
    },
    {
        key: `analytics`,
        label: t(`sandbox.dataProtection.presetItem.productAnalytics`),
        from: t(`sandbox.dataProtection.value.on`),
        to: t(`sandbox.dataProtection.value.off`),
        ticked: false,
        pointed: recommends,
    },
]);
const ticked = computed(() => LINES.value.filter((line) => line.ticked).length);

const BOX_ON = `relative grid size-3 shrink-0 place-items-center rounded-[3px] bg-primary-fill text-[0.5rem] text-fill-content`;
const BOX_OFF = `relative size-3 shrink-0 rounded-[3px] border border-line-strong bg-card`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.dataProtection.explainer.recommended.title`) }}</p>

            <figure :class="FIGURE">
                <!-- The group's header: its name, and the one button that does what the ticks say. -->
                <div class="flex items-center justify-between gap-2 border-b border-line-subtle pb-2">
                    <span class="truncate text-2xs font-medium text-content">{{ name }}</span>
                    <span class="inline-flex shrink-0 items-center rounded-md bg-primary-fill px-2 py-0.5 text-2xs text-fill-content">{{
                        t(`sandbox.dataProtection.apply`, { count: ticked }, ticked)
                    }}</span>
                </div>
                <span :class="LANE">{{
                    recommends ? t(`sandbox.dataProtection.explainer.recommended.startsTicked`) : t(`sandbox.dataProtection.explainer.recommended.startsUnticked`)
                }}</span>
                <ul class="m-0 flex list-none flex-col gap-1.5 p-0">
                    <li
                        v-for="line in LINES"
                        :key="line.key"
                        class="flex min-w-0 items-center gap-2 text-2xs"
                        :class="line.ticked ? `` : `text-subtle`"
                    >
                        <span :class="line.ticked ? BOX_ON : BOX_OFF">
                            <Icon v-if="line.ticked" name="check" />
                            <!-- The one the reader just pressed: the pointer is still on it. -->
                            <Icon v-if="line.pointed" name="pointer" class="absolute -bottom-2 -right-2 text-xs text-content" />
                        </span>
                        <span
                            class="min-w-0 truncate"
                            :class="line.ticked ? `text-content` : recommends ? `line-through decoration-line-strong` : ``"
                            >{{ line.label }}</span
                        >
                        <span class="ms-auto flex shrink-0 items-center gap-1 whitespace-nowrap">
                            <span class="text-subtle">{{ line.from }}</span>
                            <Icon name="arrow-right" class="text-[0.5rem] text-subtle" />
                            <span :class="line.ticked ? `font-medium text-content` : ``">{{ line.to }}</span>
                        </span>
                    </li>
                </ul>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.dataProtection.explainer.recommended.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
