<!-- THE WAIT FOR A SANDBOX, AS A SCENE (2026-12-23): its logo, a ring round it that fills until it is up, and its name.
     Nothing to read and nothing to press, because nothing is asked of the reader. Asleep, the logo is dim and breathes,
     slowly, as a sleeping laptop's light does; it comes back to its own colours as the ring closes, and the ground behind
     lights up with it (SandboxConnecting.vue). What the wait is made of (which link of the way is not there yet, the boot's
     steps, the probes) opens under it, and is offered only once the wait is late. -->
<script setup lang="ts">
import { DeviceRunLog, ProgressRing, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import DiagnosisChain from "../../diagnosis/DiagnosisChain.vue";
import type { ChainLink } from "../../diagnosis/presentation";
import type { WaitReading } from "./waitReading";

const { reading, details = [], chain = [] } = defineProps<{
    readonly reading: WaitReading;
    readonly image: string | null;
    readonly name: string;
    /** Verbatim lines behind "Details": the boot's steps, else what was probed. */
    readonly details?: readonly string[];
    readonly chain?: readonly ChainLink[];
}>();

const t = useT();

// Rounded for the reader who hears it, so it is not spoken anew at every beat.
const heard = computed(() => (reading.share === undefined ? undefined : Math.round(reading.share * 10) * 10));
// A sleeper's colours come back with the ring, and its breathing stops once it is more up than not; any other wait is for
// a sandbox that is not asleep.
const awake = computed(() => (reading.waking ? (reading.share ?? 0) : 1));
const STIRS_AT = 0.6;
const open = ref(false);
const behind = computed(() => reading.late && (details.length > 0 || chain.length > 0));
</script>

<template>
    <!-- The middle row is the scene, centred whatever opens in the last: a wait that grows a line must not move. -->
    <div class="grid h-full w-full grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] justify-items-center px-6" data-sandbox-wait>
        <div class="row-start-2 flex max-w-full flex-col items-center gap-6">
            <div
                class="relative flex size-28 items-center justify-center text-content"
                role="progressbar"
                :aria-label="reading.title"
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="heard"
            >
                <!-- It glides between two beats, and closes as the page comes in (SandboxGate.vue `gate-leaving`). Sized by its
                     box, which follows the reader's text size, or the logo would sit off its centre. -->
                <ProgressRing
                    :value="reading.share === undefined ? 22 : reading.share * 100"
                    :size="112"
                    :stroke="3"
                    class="absolute inset-0 size-full [&>circle:last-child]:transition-[stroke-dashoffset] [&>circle:last-child]:duration-700 [&>circle:last-child]:ease-linear in-[.gate-leaving]:[&>circle:last-child]:duration-200 in-[.gate-leaving]:[&>circle:last-child]:[stroke-dashoffset:0]"
                    :class="reading.share === undefined ? `motion-safe:animate-[spin_2.4s_linear_infinite]` : ``"
                />
                <span
                    class="flex transition-[opacity,filter] duration-700 ease-linear"
                    :style="{ opacity: 0.7 + 0.3 * awake, filter: `saturate(${0.4 + 0.6 * awake})` }"
                >
                    <SandboxLogo
                        :size="60"
                        :image="image"
                        :name="name"
                        :class="awake < STIRS_AT ? `motion-safe:animate-[pulse_3.6s_ease-in-out_infinite]` : ``"
                    />
                </span>
            </div>
            <div class="flex max-w-full flex-col items-center gap-1.5 text-center [text-shadow:var(--wallpaper-ink-shadow,none)]" role="status">
                <h2 class="max-w-full truncate text-xl font-medium tracking-tight text-content">{{ reading.title }}</h2>
                <!-- Its line's place is kept, so one that comes late moves nothing. -->
                <p class="min-h-5 max-w-sm text-balance text-sm text-muted">{{ reading.line }}</p>
            </div>
        </div>
        <div v-if="behind" class="row-start-3 flex min-h-0 w-full max-w-md flex-col items-center gap-3 pb-6 pt-3">
            <button type="button" class="shrink-0" :class="ui.textButton({ tone: `quiet`, size: `xs` })" :aria-expanded="open" @click="open = !open">
                <Icon :name="open ? `chevron-down` : `chevron-right`" class="size-3" aria-hidden="true" />
                {{ t(`sandbox.wait.details`) }}
            </button>
            <template v-if="open">
                <DiagnosisChain v-if="chain.length > 0" :links="chain" class="shrink-0 justify-center" />
                <DeviceRunLog v-if="details.length > 0" :lines="details" :running="false" class="min-h-16 w-full text-left" />
            </template>
        </div>
    </div>
</template>
