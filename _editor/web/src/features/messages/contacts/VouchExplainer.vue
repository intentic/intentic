<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX } from "../../../components/explainerAtoms";

// The (i) beside "What you vouch for": the vouch from the signer's side. A miniature of the claims form, each claim
// marked by whether you checked it yourself; the checked ones go into the stamp, signed with this sandbox's key, and
// whoever trusts this sandbox may rely on what it says. The unchecked one is left out. The stamp is the one the
// "Vouched for by" card draws on an identity (AttestationsExplainer), so the two sides read as one mechanism.

const t = useT();

// Sample claims, in the form's own words (claimWords): two checked, one not.
const CLAIMS = computed(
    () =>
        [
            { key: `kind`, label: t(`sandbox.messages.claims.kind`), value: t(`sandbox.messages.claims.kinds.organisation`), checked: true },
            {
                key: `verifiedBy`,
                label: t(`sandbox.messages.claims.verifiedBy`),
                value: t(`sandbox.messages.claims.methods.inPerson`),
                checked: true,
            },
            { key: `over18`, label: t(`sandbox.messages.claims.over18`), value: t(`sandbox.messages.claims.yes`), checked: false },
        ] as const,
);

// The vouch's stamp, as the "Vouched for by" card draws it: a dashed rim in the info tone.
const STAMP = toneTint(`info`, `soft`, `flex min-w-0 items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-2xs`);
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.attestations.claims`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.attestations.vouchExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The form, in miniature: label, value, and whether you checked it. -->
                <div
                    class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-card px-2 py-1.5 text-2xs"
                >
                    <template v-for="claim in CLAIMS" :key="claim.key">
                        <span :class="claim.checked ? `text-muted` : `text-subtle line-through`">{{ claim.label }}</span>
                        <span class="truncate" :class="claim.checked ? `text-content` : `text-subtle line-through`">{{ claim.value }}</span>
                        <span v-if="claim.checked" :class="toneInk(`success`)" class="flex items-center gap-1">
                            <Icon name="check" />{{ t(`sandbox.messages.attestations.vouchExplainer.checked`) }}
                        </span>
                        <span v-else class="flex items-center gap-1 text-subtle">
                            <Icon name="times" />{{ t(`sandbox.messages.attestations.vouchExplainer.leftOut`) }}
                        </span>
                    </template>
                </div>

                <!-- What is checked is signed, then counted by whoever trusts the signer: a column, each step under the last. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center justify-items-start gap-x-1.5 gap-y-1 ps-3">
                    <Icon name="arrow-down" :class="ARROW" />
                    <span :class="STAMP" class="max-w-full">
                        <Icon name="key" :class="toneInk(`info`)" class="shrink-0" />
                        <span class="truncate text-content">{{ t(`sandbox.messages.attestations.vouchExplainer.signed`) }}</span>
                    </span>
                    <Icon name="arrow-down" :class="ARROW" />
                    <span :class="BOX" class="max-w-full">
                        <Icon name="users" class="shrink-0" />
                        <span class="truncate">{{ t(`sandbox.messages.attestations.vouchExplainer.relies`) }}</span>
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.messages.attestations.vouchExplainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
