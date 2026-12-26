<script setup lang="ts">
import { Button, Icon, useMotion } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted } from "vue";
import { CALLED_MS, type WakeListener } from "../../../models/voice/useWakeListener";
import { meterShare } from "../../../models/voice/voiceAudio";
import { GLANCE_MS, type WakeDelivery } from "./wakeDelivery";
import { destinationLabel } from "./wakeWords";

// The one card the wake listener draws, at the top of the window where an eye lifted from anything finds it, in three
// moments of one exchange:
// - the reader speaking to the agent (the name caught, or said alone and waiting for the request): a pill with the voice
//   it hears and the request's words as they are said, under the window's lit edge (WakeGlow.vue);
// - the words it heard and where they are bound, for the moment before they go (send now, send them to the other place,
//   or drop them with Escape), or until the reader sends them when they send spoken words themselves;
// - where the words went, for a moment after.
// Seated in a text area of its own (wakeSeat.ts: Home's), it is the box's own first lines, with no card around them and
// nothing to say of where the words go or went, which is where they are read.

const t = useT();

const props = defineProps<{ listener: WakeListener; delivery: WakeDelivery; seated: boolean }>();
const emit = defineEmits<{ open: [id: string] }>();

const pending = computed(() => props.delivery.pending.value);
const sent = computed(() => props.delivery.sent.value);
const addressed = computed(() => props.listener.addressed.value);
const waitingForRequest = computed(() => props.listener.mode.value === `called` && props.listener.modeUntil.value !== undefined);
const listening = computed(
    () => pending.value === undefined && props.listener.phase.value === `listening` && (addressed.value !== undefined || waitingForRequest.value),
);
// The name said alone, nothing said since: the bar runs out on the moment it waits for the request.
const counting = computed(() => listening.value && addressed.value === undefined && waitingForRequest.value);
// Ticks only while a bar runs out under a card: the listener is mounted for the window's whole life, and a clock ten times
// a second with nothing on screen kept waking the page for nothing.
const now = useNow(() => (pending.value !== undefined && !waits.value) || counting.value, 100);

const word = computed(() => props.listener.word.value);

// How much of the moment is left, 1 → 0: the bar under the card empties as it runs out.
const left = (until: number | undefined, span: number): number => (until === undefined ? 0 : Math.max(0, Math.min(1, (until - now.value) / span)));
const pendingLeft = computed(() => left(pending.value?.until, GLANCE_MS));
// Waiting for the reader's Send rather than running out: no bar, and the press is the send itself, not a hurry.
const waits = computed(() => pending.value !== undefined && pending.value.until === undefined);
const calledLeft = computed(() => left(props.listener.modeUntil.value, CALLED_MS));

// The words so far, their end where they run long: what is being said now is what the reader checks.
const SHOWN_CHARS = 64;
const words = computed(() => {
    const said = addressed.value?.words ?? ``;
    return props.seated || said.length <= SHOWN_CHARS ? said : `…${said.slice(-SHOWN_CHARS).replace(/^\S*\s/u, ``)}`;
});

// The voice it hears, as five bars that rise with it; even and still where the reader asked for less motion.
const { reduced } = useMotion();
const BARS = [0.5, 0.8, 1, 0.75, 0.45];
const bars = computed(() => {
    const voice = reduced.value || !listening.value ? 0.4 : meterShare(props.listener.level.value);
    return BARS.map((share) => Math.round(4 + voice * 12 * share));
});

const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape` && pending.value !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        props.delivery.cancel();
    }
};
onMounted(() => window.addEventListener(`keydown`, onKey, { capture: true }));
onBeforeUnmount(() => window.removeEventListener(`keydown`, onKey, { capture: true }));
</script>

<template>
    <div :class="seated ? 'contents' : 'pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3'" aria-live="polite">
        <Transition
            mode="out-in"
            enter-active-class="transition duration-150 ease-out"
            enter-from-class="-translate-y-2 opacity-0"
            leave-active-class="transition duration-150 ease-in"
            leave-to-class="-translate-y-2 opacity-0"
        >
            <section
                v-if="pending !== undefined"
                role="dialog"
                :aria-label="t(`chat.wake.heardLabel`, { word })"
                class="pointer-events-auto relative w-full overflow-hidden"
                :class="seated ? 'rounded-t-2xl' : 'max-w-md rounded-xl border border-line-strong bg-card shadow-lg'"
                data-wake="pending"
            >
                <div class="flex flex-col gap-2" :class="seated ? 'px-4 pt-3 pb-2' : 'p-3'">
                    <p v-if="!seated" class="flex items-center gap-1.5 text-2xs text-muted">
                        <Icon name="microphone" class="text-primary-500" />{{ t(`chat.wake.heardLabel`, { word }) }}
                    </p>
                    <p class="line-clamp-3 text-sm text-content">{{ seated ? pending.text : `“${pending.text}”` }}</p>
                    <p v-if="!seated" class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-content">
                        <Icon :name="pending.to.route.kind === `new` ? `plus` : `comments`" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 truncate">{{ destinationLabel(pending.to) }}</span>
                    </p>
                    <div class="flex flex-wrap items-center gap-1.5">
                        <Button tier="accent" size="small" thumb @click="delivery.sendNow">{{ waits ? t(`chat.wake.send`) : t(`chat.wake.sendNow`) }}</Button>
                        <Button v-if="pending.instead !== undefined" size="small" thumb tier="quiet" @click="delivery.switchRoute">
                            {{ t(`chat.wake.instead`, { destination: destinationLabel(pending.instead) }) }}
                        </Button>
                        <Button size="small" thumb tier="quiet" class="ml-auto" @click="delivery.cancel">{{ t(`chat.wake.cancel`) }}</Button>
                    </div>
                </div>
                <div
                    v-if="!waits"
                    class="absolute inset-x-0 bottom-0 h-0.5 bg-primary-500/70 transition-[width] duration-100 ease-linear"
                    :style="{ width: `${pendingLeft * 100}%` }"
                ></div>
            </section>

            <section
                v-else-if="listening"
                role="status"
                class="pointer-events-auto relative flex min-w-0 gap-2.5 overflow-hidden text-sm text-content"
                :class="
                    seated
                        ? 'w-full items-baseline rounded-t-2xl px-4 pt-3 pb-2'
                        : 'max-w-md items-center rounded-full border border-primary-500/50 bg-card py-2 pr-3.5 pl-3 shadow-lg'
                "
                data-wake="listening"
            >
                <span v-if="!seated" class="flex h-4 shrink-0 items-center gap-0.5" aria-hidden="true">
                    <span v-for="(height, index) in bars" :key="index" class="w-0.75 rounded-full bg-primary-500" :style="{ height: `${height}px` }"></span>
                </span>
                <span class="shrink-0 font-semibold text-primary-500">{{ word }}</span>
                <span v-if="words === ``" class="min-w-0 truncate text-muted">{{
                    addressed === undefined ? t(`chat.wake.called`, { word }) : t(`chat.wake.listening`)
                }}</span>
                <!-- Not announced word by word: the card that follows reads the whole request out once. -->
                <span v-else class="min-w-0" :class="{ truncate: !seated }" aria-hidden="true">{{ words }}</span>
                <span class="h-3.5 w-px shrink-0 bg-content motion-safe:animate-pulse" :class="{ 'self-end': seated }" aria-hidden="true"></span>
                <div v-if="counting" class="absolute inset-x-0 bottom-0 h-0.5 bg-primary-500/70" :style="{ width: `${calledLeft * 100}%` }"></div>
            </section>

            <!-- A chip floating over the page: the card's last word, and the way to the conversation it went to. -->
            <button
                v-else-if="sent !== undefined && !seated"
                type="button"
                class="ui-chip pointer-events-auto max-w-md min-w-0 bg-card shadow-lg"
                data-wake="sent"
                @click="emit(`open`, sent.id)"
            >
                <Icon name="check" class="shrink-0 text-success" />
                <span class="min-w-0 truncate">{{ t(`chat.wake.sentTo`, { destination: destinationLabel(sent.to) }) }}</span>
                <span class="shrink-0 text-muted">{{ t(`chat.wake.open`) }}</span>
            </button>
        </Transition>
    </div>
</template>
