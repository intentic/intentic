<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../components/explainerAtoms";

// The (i) beside "Leaks": a leak and its two cures, drawn as a small table of what an untrusted provider reads. Two
// columns, the value that leaked and another one like it; three rows, before anything, after reporting it (that exact
// value is masked from then on), after hardening (the shield now catches values like it too) (schemas/privacy-leaks.ts,
// PrivacyLeaks.vue). The token chip is the one the Trusted providers card draws, so the two read as one shield.

const t = useT();

// Numbers, which no language translates; tokens spelled as the shield writes them.
const LEAKED = `601 234 567`;
const LIKE_IT = `502 987 654`;

interface Cell {
    readonly text: string;
    readonly token: boolean;
}
interface Step {
    readonly key: string;
    readonly icon: IconName;
    readonly ink: string;
    readonly label: string;
    readonly cells: readonly [Cell, Cell];
}

const raw = (text: string): Cell => ({ text, token: false });
const token = (text: string): Cell => ({ text, token: true });

const STEPS = computed<readonly Step[]>(() => [
    {
        key: `leaked`,
        icon: `exclamation-triangle`,
        ink: toneInk(`warning`),
        label: t(`sandbox.agentPrivacyShield.leaks.explainer.leaked`),
        cells: [raw(LEAKED), raw(LIKE_IT)],
    },
    {
        key: `reported`,
        icon: `shield`,
        ink: `text-subtle`,
        label: t(`sandbox.agentPrivacyShield.leaks.explainer.reported`),
        cells: [token(`⟦PHONE_1⟧`), raw(LIKE_IT)],
    },
    {
        key: `hardened`,
        icon: `hammer`,
        ink: `text-subtle`,
        label: t(`sandbox.agentPrivacyShield.leaks.explainer.hardened`),
        cells: [token(`⟦PHONE_1⟧`), token(`⟦PHONE_2⟧`)],
    },
]);

// A token as the Trusted providers explainer draws it; a value that went out as it is, in the warning hue.
const TOKEN_CHIP = toneTint(`primary`, `soft`, `justify-self-start rounded-sm border px-1 font-mono text-[0.625rem] leading-4`);
const RAW_CHIP = toneTint(`warning`, `strong`, `justify-self-start rounded-sm border px-1 font-mono text-[0.625rem] leading-4 text-content`);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.agentPrivacyShield.leaks.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.agentPrivacyShield.leaks.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="LANE" class="flex items-center gap-1"
                    ><Icon name="cpu" />{{ t(`sandbox.agentPrivacyShield.leaks.explainer.reads`) }}</span
                >
                <div class="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
                    <span />
                    <span class="text-[0.625rem] leading-none text-subtle">{{ t(`sandbox.agentPrivacyShield.leaks.explainer.thisValue`) }}</span>
                    <span class="text-[0.625rem] leading-none text-subtle">{{ t(`sandbox.agentPrivacyShield.leaks.explainer.likeIt`) }}</span>
                    <template v-for="step in STEPS" :key="step.key">
                        <span class="flex items-center gap-1 text-2xs text-content"
                            ><Icon :name="step.icon" :class="step.ink" />{{ step.label }}</span
                        >
                        <span
                            v-for="(cell, index) in step.cells"
                            :key="index"
                            :class="cell.token ? TOKEN_CHIP : RAW_CHIP"
                            class="max-w-full truncate"
                            >{{ cell.text }}</span
                        >
                    </template>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.agentPrivacyShield.leaks.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
