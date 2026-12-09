<script setup lang="ts">
import { Icon, InfoHint, toneDot, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../../components/explainerAtoms";

// The (i) beside a computer's Sound: what this sandbox may hear there, drawn rather than told. Each source on the
// computer passes through its switch on the computer's card (hearOutput, hearMic, the Permissions link beside the card):
// what it plays, switched on, reaches a listening session as sound and comes out as a transcript; the microphone,
// switched off, is not heard at all. Under it, the computer's own screen with the notice its agent raises while anything
// here hears it (indicator.ts, listeningSentence), the person at that computer being the one told. Its sibling on the same
// page, the Camera card, draws time instead: when the camera's light is on.

const t = useT();
defineProps<{ label: string }>();

const notice = computed(() =>
    t(`sandbox.deviceSound.explainer.notice`, { sandbox: `alpha.example.dev`, what: t(`sandbox.deviceSound.explainer.speakers`) }),
);

// A card switch drawn small, on and off.
const TRACK = `relative inline-flex h-3 w-5 shrink-0 justify-self-center rounded-full`;
const KNOB = `absolute top-0.5 size-2 rounded-full bg-card shadow-sm`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.deviceSound.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Source, its switch, what crosses, what it becomes here: one row per source. The Permissions lane spans
                     the switch and the line after it, so the switch column is a switch wide and a phone keeps the sources' names. -->
                <div class="grid grid-cols-[minmax(0,auto)_auto_minmax(2.5rem,1fr)_minmax(0,auto)] items-center gap-x-1.5 gap-y-2">
                    <span :class="LANE">{{ t(`sandbox.deviceSound.explainer.computer`) }}</span>
                    <span :class="LANE" class="col-span-2 min-w-0 truncate">{{ t(`sandbox.deviceSound.permissions`) }}</span>
                    <span :class="LANE">{{ t(`shared.thisSandbox`) }}</span>

                    <span :class="BOX" class="min-w-0"
                        ><Icon name="volume-up" class="text-subtle" /><span class="truncate">{{ t(`sandbox.listening.output`) }}</span></span
                    >
                    <span :class="TRACK" class="bg-primary-fill"><span :class="KNOB" class="right-0.5" /></span>
                    <span class="flex min-w-0 items-center gap-0.5 text-primary">
                        <svg viewBox="0 0 24 12" preserveAspectRatio="none" class="block h-3 min-w-0 flex-1" aria-hidden="true">
                            <path
                                d="M0 6 Q3 0 6 6 T12 6 T18 6 T24 6"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.5"
                                vector-effect="non-scaling-stroke"
                            />
                        </svg>
                        <Icon name="arrow-right" :class="ARROW" />
                    </span>
                    <span class="flex w-24 min-w-0 flex-col gap-0.5 rounded-md border border-line bg-card px-1.5 py-1 shadow-sm">
                        <span class="flex items-center gap-1 text-[0.625rem] leading-none text-subtle"
                            ><Icon name="align-left" />{{ t(`sandbox.listening.transcript`) }}</span
                        >
                        <span class="line-clamp-2 text-2xs italic leading-tight text-muted">{{ t(`sandbox.deviceSound.explainer.sampleLine`) }}</span>
                    </span>

                    <span :class="BOX_FADED" class="min-w-0"
                        ><Icon name="microphone" /><span class="truncate">{{ t(`sandbox.listening.mic`) }}</span></span
                    >
                    <span :class="TRACK" class="border border-line-strong"
                        ><span :class="KNOB" class="left-px top-px bg-line-strong shadow-none"
                    /></span>
                    <span class="h-px min-w-0 border-t border-dashed border-line-strong" />
                    <span :class="BOX_FADED" class="justify-self-start"><Icon name="ban" />{{ t(`sandbox.deviceSound.explainer.notHeard`) }}</span>
                </div>

                <!-- The computer's own screen, with the notice it shows while anything here hears it. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.deviceSound.explainer.onComputer`) }}</span>
                    <div class="flex flex-col items-center">
                        <div class="flex h-10 w-full justify-center rounded-md border border-line bg-card">
                            <span
                                :class="toneTint(`danger`, `strong`)"
                                class="-mt-px flex h-5 min-w-0 max-w-[92%] items-center gap-1.5 rounded-b-md border border-t-0 px-2 text-[0.625rem] text-content"
                            >
                                <span :class="toneDot(`danger`)" class="size-1.5 shrink-0 rounded-full" />
                                <span class="truncate">{{ notice }}</span>
                            </span>
                        </div>
                        <span class="h-1.5 w-1 bg-line-strong" />
                        <span class="h-0.5 w-8 rounded-full bg-line-strong" />
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.deviceSound.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
