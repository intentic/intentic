<!-- What a card's proof says, beside the name: a check for a signature that verified, a warning for one that failed, a
     clock for one not checked yet, and nothing at all for an unsigned record (what most feeds are). Pressing it opens the
     envelope, where the whole chain of checks is. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import type { Proof } from "../server/records.js";
import { type Seal, shortKey } from "./envelope";

const { seal, proof } = defineProps<{ seal: Exclude<Seal, undefined>; proof: Proof }>();
const emit = defineEmits<{ open: [] }>();

const LOOK = {
    verified: { icon: `check-circle`, ink: `text-success`, tone: `success` },
    failed: { icon: `exclamation-triangle`, ink: `text-danger`, tone: `danger` },
    pending: { icon: `clock`, ink: `text-subtle`, tone: undefined },
} as const satisfies Record<Exclude<Seal, undefined>, { icon: IconName; ink: string; tone: `success` | `danger` | undefined }>;
const look = computed(() => LOOK[seal]);

// The hover card: the verdict, then the scheme and what binds the name, as facts.
const tip = computed(() => ({
    title: t(`proof.seal.${seal}`),
    tone: look.value.tone,
    rows: [
        { label: t(`envelope.scheme`), value: t(`proof.scheme.${proof.scheme}`) },
        ...(proof.binding === undefined
            ? []
            : [{ label: t(`proof.binding.${proof.binding.kind}`), value: proof.binding.verified ? (proof.binding.kind === `key` ? shortKey(proof.binding.value) : proof.binding.value) : t(`proof.claimed`), tone: proof.binding.verified ? (`success` as const) : undefined }]),
    ],
    note: proof.detail,
}));
</script>

<template>
    <button
        v-tooltip.bottom="tip"
        type="button"
        class="inline-flex shrink-0 items-center rounded-sm text-xs focus-visible:outline-2"
        :class="look.ink"
        :aria-label="t(`proof.seal.${seal}`)"
        @click.stop="emit(`open`)"
    >
        <Icon :name="look.icon" />
    </button>
</template>
