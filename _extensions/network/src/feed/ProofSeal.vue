<!-- What a card's proof says, beside the name: a check for a signature that verified, a warning for one that failed, a
     clock for one not checked yet, and nothing at all for an unsigned record (what most feeds are). Its hover card names
     the key by the three words its face goes with, never by a slice of base64. Pressing it opens the envelope, where the
     whole chain of checks is. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import type { Proof } from "../server/records.js";
import type { Seal } from "./envelope";

const { seal, proof, keyName } = defineProps<{ seal: Exclude<Seal, undefined>; proof: Proof; keyName: string | undefined }>();
const emit = defineEmits<{ open: [] }>();

const LOOK = {
    verified: { icon: `check-circle`, ink: `text-success`, tone: `success` },
    failed: { icon: `exclamation-triangle`, ink: `text-danger`, tone: `danger` },
    pending: { icon: `clock`, ink: `text-subtle`, tone: undefined },
} as const satisfies Record<Exclude<Seal, undefined>, { icon: IconName; ink: string; tone: `success` | `danger` | undefined }>;
const look = computed(() => LOOK[seal]);

// The hover card: the verdict, then the scheme, the key and what binds the name, as facts.
const tip = computed(() => {
    const binding = proof.binding;
    const byKey = binding?.kind === `key`;
    return {
        title: t(`proof.seal.${seal}`),
        tone: look.value.tone,
        rows: [
            { label: t(`envelope.scheme`), value: t(`proof.scheme.${proof.scheme}`) },
            ...(keyName === undefined || byKey ? [] : [{ label: t(`proof.key`), value: keyName }]),
            ...(binding === undefined
                ? []
                : [{ label: t(`proof.binding.${binding.kind}`), value: binding.verified ? ((byKey ? keyName : undefined) ?? binding.value) : t(`proof.claimed`), tone: binding.verified ? (`success` as const) : undefined }]),
        ],
        note: proof.detail,
    };
});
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
