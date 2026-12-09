<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../../components/explainerAtoms";
import { sandboxFace } from "../../../../models/messages/sandboxFace";

// The (i) beside "Vouched for by": another sandbox's signed word, drawn as a stamp on this sandbox's identity card,
// the voucher's face on the stamp and its claims inside, then carried to two readers who weigh it differently. It says
// who vouched and for what, never that it is true: which issuers count is each reader's own choice (s2s-identity.ts,
// ATTESTATIONS). The other side, signing one, is the vouch form's own card (VouchExplainer), drawn on the same stamp.

const t = useT();

// Sample faces and names, labelled as such on the card.
const subject = sandboxFace(`sample:profile-explainer`);
const voucherFace = sandboxFace(`sample:vouch-explainer-voucher`);
const READERS = [sandboxFace(`sample:vouch-explainer-reader-a`), sandboxFace(`sample:vouch-explainer-reader-b`)] as const;
const voucher = computed(() => t(`sandbox.messages.attestations.explainer.voucher`));

// The vouch's stamp, which the vouch form's card draws the same way: a dashed rim in the info tone.
const STAMP = toneTint(`info`, `soft`, `flex min-w-0 flex-col gap-0.5 rounded-md border border-dashed px-1.5 py-1`);
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.attestations.about`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.attestations.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <div class="grid grid-cols-[minmax(0,1.15fr)_1.75rem_minmax(0,1fr)] items-center">
                    <span :class="LANE" class="pb-1.5">{{ t(`sandbox.messages.attestations.explainer.carries`) }}</span>
                    <span />
                    <span :class="LANE" class="pb-1.5">{{ t(`sandbox.messages.attestations.explainer.decides`) }}</span>

                    <!-- This sandbox's identity, the stamp on it. -->
                    <div class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-line bg-card p-1.5 shadow-sm">
                        <span class="flex min-w-0 items-center gap-1.5">
                            <Avatar :size="18" :src="subject" />
                            <span class="truncate text-2xs font-medium text-content">{{ t(`sandbox.messages.attestations.explainer.subject`) }}</span>
                        </span>
                        <span :class="STAMP">
                            <span class="flex min-w-0 items-center gap-1 text-[0.625rem] leading-tight">
                                <Avatar :size="12" :src="voucherFace" />
                                <span :class="toneInk(`info`)" class="truncate">{{
                                    t(`sandbox.messages.attestations.explainer.vouches`, { name: voucher })
                                }}</span>
                            </span>
                            <span class="truncate text-[0.625rem] italic leading-tight text-content">
                                {{ t(`sandbox.messages.claims.kinds.organisation`) }}, {{ t(`sandbox.messages.attestations.explainer.org`) }}
                            </span>
                        </span>
                    </div>

                    <!-- Carried out to whoever reads the identity. -->
                    <svg viewBox="0 0 28 60" preserveAspectRatio="none" class="block h-15 w-full text-line-strong" aria-hidden="true">
                        <path d="M0 30 L28 12 M0 30 L28 48" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" />
                    </svg>

                    <!-- Two readers, one choice each: the voucher counts for one and not the other. -->
                    <div class="flex min-w-0 flex-col gap-2">
                        <span class="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-content">
                            <Avatar :size="18" :src="READERS[0]" />
                            <span class="min-w-0 flex-1">{{ t(`sandbox.messages.attestations.explainer.trusts`, { name: voucher }) }}</span>
                            <Icon name="check-circle" :class="toneInk(`success`)" class="shrink-0" />
                        </span>
                        <span class="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-subtle">
                            <Avatar :size="18" :src="READERS[1]" idle />
                            <span class="min-w-0 flex-1">{{ t(`sandbox.messages.attestations.explainer.trustsNot`, { name: voucher }) }}</span>
                            <Icon name="minus" class="shrink-0" />
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.messages.attestations.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
