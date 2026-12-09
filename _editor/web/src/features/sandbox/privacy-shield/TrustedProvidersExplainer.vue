<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { LANE } from "../../../components/explainerAtoms";

// The (i) beside "Trusted providers": one sample line with a name in it, forking to the two kinds of provider. A trusted
// one reads the name as it is; every other one, while the shield is on, reads the token the name became (tokens.ts
// tokenOf: `⟦PERSON_1⟧`). The Leaks card beside it draws the same token chip, so the two read as one shield.

const t = useT();

// A name, which no language translates; the token is spelled exactly as the shield writes one.
const NAME = `Anna Kowalska`;
const TOKEN = `⟦PERSON_1⟧`;

// A token as the Leaks explainer draws it too.
const TOKEN_CHIP = toneTint(`primary`, `soft`, `rounded-sm border px-1 font-mono text-[0.625rem] leading-4`);
const LINE = `flex min-w-0 flex-wrap items-center gap-1 rounded-md border border-line bg-card px-1.5 py-1 text-2xs text-content`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.agentPrivacyShield.trustedProviders`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.agentPrivacyShield.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-1 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The line as it leaves this machine. -->
                <span :class="LINE" class="self-center">
                    <span class="text-muted">{{ t(`sandbox.agentPrivacyShield.explainer.to`) }}</span>
                    <span class="rounded-sm bg-line-subtle px-0.5">{{ NAME }}</span>
                </span>
                <!-- It forks: two columns, so each half's centre is where its line lands. -->
                <svg viewBox="0 0 300 18" preserveAspectRatio="none" class="block h-4.5 w-full text-line-strong" aria-hidden="true">
                    <path d="M150 0 L75 18 M150 0 L225 18" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" />
                </svg>
                <div class="grid grid-cols-2 gap-2">
                    <div class="flex min-w-0 flex-col gap-1.5">
                        <span :class="LANE" class="flex items-center gap-1"
                            ><Icon name="check-circle" :class="toneInk(`success`)" />{{ t(`sandbox.agentPrivacyShield.explainer.trusted`) }}</span
                        >
                        <span :class="LINE">
                            <span class="text-muted">{{ t(`sandbox.agentPrivacyShield.explainer.to`) }}</span>
                            <span class="truncate">{{ NAME }}</span>
                        </span>
                        <span class="flex items-center gap-1 text-2xs text-muted"
                            ><Icon name="eye" class="text-subtle" />{{ t(`sandbox.agentPrivacyShield.explainer.asItIs`) }}</span
                        >
                    </div>
                    <div class="flex min-w-0 flex-col gap-1.5">
                        <span :class="LANE" class="flex items-center gap-1"
                            ><Icon name="cpu" class="text-subtle" />{{ t(`sandbox.agentPrivacyShield.explainer.others`) }}</span
                        >
                        <span :class="LINE">
                            <span class="text-muted">{{ t(`sandbox.agentPrivacyShield.explainer.to`) }}</span>
                            <span :class="TOKEN_CHIP">{{ TOKEN }}</span>
                        </span>
                        <span class="flex items-center gap-1 text-2xs text-muted"
                            ><Icon name="shield" :class="toneInk(`primary`)" />{{ t(`sandbox.agentPrivacyShield.explainer.whileOn`) }}</span
                        >
                    </div>
                </div>
                <figcaption class="pt-1 text-2xs text-subtle">{{ t(`sandbox.agentPrivacyShield.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
