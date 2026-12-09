<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneRim, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { LANE, SEGMENT } from "../../../../components/explainerAtoms";

// The (i) beside "Conversation permissions": when a revoke bites, drawn as one conversation's track. The turn running
// when Revoke is pressed keeps the yes it mounted to its end; the next time the conversation would use it, it runs
// without (StandingGrants.vue's header). The pin is the same one the sandbox-wide card draws, so the two read as a pair
// on one page; this one cuts a single track, that one cuts two lanes.

const t = useT();

// The press, as a flag on its pole: shared in look with SandboxGrantsExplainer.vue.
const PIN = toneTint(`danger`, `soft`, `rounded-sm border px-1 py-0.5 text-[0.625rem] leading-none`);
const POLE = toneRim(`danger`, `strong`, `w-0 flex-1 border-s`);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`needs.grants.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`needs.grants.explainer.conversationTitle`) }}</p>

            <figure class="m-0 flex flex-col gap-1.5 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="LANE" class="flex items-center gap-1"><Icon name="comments" />{{ t(`needs.grants.explainer.oneConversation`) }}</span>

                <!-- The track, and the pin through it a little way into the running turn: pressed while it runs, and what
                     the turn started with carries on past it. -->
                <div class="relative grid grid-cols-[3fr_2fr] gap-1 pt-5">
                    <span :class="[SEGMENT, toneTint(`success`, `strong`, `border text-content`)]" class="h-6">
                        <!-- Its name at the start, its key held to the very end, past the press. -->
                        <span class="flex w-full min-w-0 items-center justify-between gap-1 px-0.5">
                            <span class="flex min-w-0 items-center gap-1"
                                ><Icon name="play" class="shrink-0 text-subtle" /><span class="truncate">{{
                                    t(`needs.grants.explainer.running`)
                                }}</span></span
                            >
                            <Icon name="key" :class="toneInk(`success`)" class="shrink-0" />
                        </span>
                    </span>
                    <span :class="SEGMENT" class="h-6 gap-1 border border-dashed border-line text-subtle">
                        <span class="truncate">{{ t(`needs.grants.explainer.nextUse`) }}</span>
                        <Icon name="key" class="opacity-60" />
                        <Icon name="times" class="-ms-1" />
                    </span>
                    <span
                        class="pointer-events-none absolute inset-y-0 start-[44%] flex -translate-x-1/2 flex-col items-center rtl:translate-x-1/2"
                        aria-hidden="true"
                    >
                        <span :class="PIN">{{ t(`ui.action.revoke`) }}</span>
                        <span :class="POLE" />
                    </span>
                </div>
                <div class="grid grid-cols-[3fr_2fr] gap-1 text-2xs leading-snug">
                    <span class="text-muted">{{ t(`needs.grants.explainer.keeps`) }}</span>
                    <span class="text-muted">{{ t(`needs.grants.explainer.without`) }}</span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
