<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { BOX, BOX_FADED, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside "not in use": why a place nobody uses is listed at all. One sample place twice, before and after the
// single switch that opens it (a DataFlow's `active`, its `switch`): off, the path to it is cut and nothing travels;
// on, data flows and the place moves up into In use, where the officer lists it as a recipient.

const t = useT();

// A switch drawn small, off or on, the shape every toggle in the editor has.
const TRACK = `flex h-3 w-5 shrink-0 items-center rounded-full p-px`;
const KNOB = `size-2.5 rounded-full bg-card shadow-sm`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.dataProtection.notInUse`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.dataProtection.explainer.idle.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[auto_auto_minmax(1rem,1fr)_minmax(0,auto)] items-center gap-x-2 gap-y-1.5">
                    <!-- Now: the switch off, the path cut, the place listed faintly as its row is. -->
                    <span :class="LANE" class="col-span-4">{{ t(`sandbox.dataProtection.explainer.idle.now`) }}</span>
                    <span :class="TRACK" class="justify-start bg-line-strong"><span :class="KNOB" /></span>
                    <span :class="BOX"><Icon name="box" class="text-subtle" />{{ t(`sandbox.dataProtection.explainer.idle.sandbox`) }}</span>
                    <span class="flex min-w-0 items-center gap-1 text-[0.625rem] leading-none text-subtle">
                        <span class="w-full min-w-3 border-t border-dashed border-line-strong" />
                        <Icon name="link-broken" class="shrink-0" />
                        <span class="w-full min-w-3 border-t border-dashed border-line-strong" />
                    </span>
                    <span :class="BOX_FADED" class="max-w-full opacity-70"
                        ><Icon name="eye" class="shrink-0" /><span class="truncate">{{
                            t(`sandbox.dataProtection.kind.productAnalytics`)
                        }}</span></span
                    >

                    <!-- After it: the same row, the switch on, data flowing, and the place gone up to In use. -->
                    <span :class="LANE" class="col-span-4 mt-1.5">{{ t(`sandbox.dataProtection.explainer.idle.switched`) }}</span>
                    <span :class="TRACK" class="justify-end bg-primary-fill"><span :class="KNOB" /></span>
                    <span :class="BOX"><Icon name="box" class="text-subtle" />{{ t(`sandbox.dataProtection.explainer.idle.sandbox`) }}</span>
                    <span class="flex min-w-0 items-center text-subtle">
                        <span class="h-px w-full min-w-3 bg-line-strong" />
                        <Icon name="arrow-right" class="shrink-0 text-2xs" />
                    </span>
                    <span class="flex min-w-0 flex-col items-start gap-1">
                        <span :class="BOX" class="max-w-full"
                            ><Icon name="eye" class="shrink-0 text-subtle" /><span class="truncate">{{
                                t(`sandbox.dataProtection.kind.productAnalytics`)
                            }}</span></span
                        >
                        <span class="flex items-center gap-1 text-[0.625rem] leading-none text-muted"
                            ><Icon name="arrow-up" />{{ t(`sandbox.dataProtection.inUse`) }}</span
                        >
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.dataProtection.explainer.idle.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
