<script setup lang="ts">
import { Icon, type IconName, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onUnmounted, ref, watch } from "vue";
import { type CardAct, cardAct, type CardScene, clock } from "./capture";
import { SMALL_PLATE } from "./plate";

/* WHAT WAS TAKEN, in the corner for a few seconds: that it is on the clipboard, whether it is in the sandbox, and what can still be
   done with it. It goes by itself, and stays for as long as the pointer is on it or something is still on its way. */

const { scene, picture } = defineProps<{ scene: CardScene; picture: ArrayBuffer; isClear: boolean }>();

const t = useT();
const url = URL.createObjectURL(new Blob([picture], { type: `image/png` }));
onUnmounted(() => URL.revokeObjectURL(url));

const act = (what: CardAct): void => {
    cardAct(what).catch((error: unknown) => {
        console.error(`[capture]`, error);
        failed.value = what;
    });
};
const failed = ref<CardAct>();

const isGoing = computed(() => scene.sent.is === `going` || scene.sent.is === `waking`);
/** What the clipboard has now, or why it has not. */
const line = computed((): { icon: IconName; words: string; tone: string } => {
    const good = (words: string) => ({ icon: `check`, words, tone: `text-success` }) as const;
    const bad = (words: string) => ({ icon: `exclamation-circle`, words, tone: `text-danger` }) as const;
    const said = (words: string) => ({ icon: `info-circle`, words, tone: `text-subtle` }) as const;
    switch (scene.text.is) {
        case `copied`:
            return good(t(`desktop.capture.textCopied`));
        case `empty`:
            return said(t(`desktop.capture.noText`));
        case `unable`:
            return said(t(`desktop.capture.cannotRead`));
        case `failed`:
            return bad(t(`desktop.capture.textFailed`));
        default:
    }
    if (scene.lost) {
        return bad(t(`desktop.capture.lost`));
    }
    if (scene.failed !== null) {
        return bad(t(`desktop.capture.notCopied`));
    }
    if (scene.partly) {
        return said(t(`desktop.capture.copiedPartly`));
    }
    return good(scene.video === null ? t(`desktop.capture.copied`) : t(`desktop.capture.copiedVideo`));
});
/** Nearly as wide to its height as the place for it: filled, without two thin bars. */
const isNear = computed(() => Math.abs(scene.size[0] / scene.size[1] / (300 / 160) - 1) < 0.12);
const size = computed(() => {
    if (scene.video === null) {
        return `${scene.size[0]} × ${scene.size[1]}`;
    }
    const megabytes = scene.video.bytes / 1_000_000;
    if (megabytes < 0.1) {
        return `${Math.ceil(megabytes * 1000)} kB`;
    }
    return `${megabytes >= 10 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`;
});
const sent = computed((): string => {
    const name = scene.to?.name ?? ``;
    switch (scene.sent.is) {
        case `going`:
            return t(`desktop.capture.going`, { name });
        case `waking`:
            return t(`desktop.capture.waking`, { name });
        case `there`:
            return t(`desktop.capture.there`, { name });
        case `failed`:
            return t(`desktop.capture.notSent`, { name });
        default:
            return t(`desktop.capture.sendTo`, { name });
    }
});

interface Press {
    readonly act: CardAct;
    readonly icon: IconName;
    readonly words: string;
    readonly isOn?: boolean;
    readonly isBusy?: boolean;
    readonly isOff?: boolean;
}
const text = computed((): Press => {
    const { is } = scene.text;
    return {
        act: `text`,
        icon: `mark-text`,
        words: is === `going` ? t(`desktop.capture.readingText`) : t(`desktop.capture.copyText`),
        isBusy: is === `going`,
        isOff: is === `empty` || is === `unable`,
    };
});
const presses = computed((): Press[] => (scene.lost ? [] : offered.value));
const offered = computed((): Press[] => [
    ...(scene.video === null
        ? [{ act: `edit`, icon: `pencil`, words: t(`desktop.capture.edit`) } as const]
        : [{ act: `open`, icon: `play`, words: t(`desktop.capture.open`) } as const]),
    ...(scene.to === null ? [] : [{ act: `chat`, icon: `comments`, words: t(`desktop.capture.ask`) } as const]),
    ...(scene.video === null
        ? [
              {
                  act: `save`,
                  icon: scene.saved ? `check` : `download`,
                  words: scene.saved ? t(`desktop.capture.saved`) : t(`desktop.capture.save`),
                  isOn: scene.saved,
                  isOff: scene.saved,
              } as const,
          ]
        : []),
    ...(scene.video === null && scene.to !== null ? [text.value] : []),
]);

/* HOW LONG IT STAYS. */

const isHeld = ref(false);
let goes: ReturnType<typeof setTimeout> | undefined;
watch(
    [isHeld, () => scene],
    () => {
        clearTimeout(goes);
        if (isHeld.value || isGoing.value || scene.text.is === `going`) {
            return;
        }
        const isBad = scene.lost || scene.failed !== null || scene.sent.is === `failed`;
        goes = setTimeout(() => act(`close`), isBad ? 20_000 : 6000);
    },
    { immediate: true },
);
onUnmounted(() => clearTimeout(goes));
</script>

<template>
    <div class="flex h-dvh items-end justify-end" :class="{ 'p-6': isClear }">
        <section
            class="capture-card group relative flex w-75 flex-col overflow-hidden"
            :class="isClear ? [SMALL_PLATE, `rounded-xl`] : `h-full bg-card`"
            :aria-label="line.words"
            data-test="capture-card"
            @pointerenter="isHeld = true"
            @pointerleave="isHeld = false"
        >
            <button
                type="button"
                class="relative block w-full overflow-hidden bg-canvas"
                :class="[isClear ? `h-40` : `min-h-0 flex-1`, scene.lost ? `opacity-60` : `cursor-pointer`]"
                :disabled="scene.lost"
                :aria-label="scene.video === null ? t(`desktop.capture.edit`) : t(`desktop.capture.open`)"
                @click="act(scene.video === null ? `edit` : `open`)"
            >
                <img :src="url" alt="" class="size-full" :class="isNear ? `object-cover` : `object-contain`" draggable="false" />
                <span
                    v-if="scene.video"
                    class="absolute inset-0 m-auto flex size-11 items-center justify-center rounded-full bg-black/60 text-xl text-white"
                >
                    <Icon name="play" />
                </span>
                <time v-if="scene.video" class="absolute right-2 bottom-2 rounded-md bg-black/75 px-1.5 py-0.5 text-2xs font-medium text-white tabular-nums">{{
                    clock(scene.video.seconds)
                }}</time>
            </button>
            <button
                type="button"
                class="absolute top-2 right-2 flex size-6 cursor-pointer items-center justify-center rounded-full bg-card text-content opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                :aria-label="t(`ui.action.close`)"
                data-test="capture-close"
                @click="act(`close`)"
            >
                <Icon name="times" />
            </button>
            <div class="flex items-center gap-2 px-3 pt-2.5 text-sm">
                <Icon :name="line.icon" :class="line.tone" />
                <span class="flex-1 truncate font-medium" data-test="capture-said">{{ line.words }}</span>
                <span v-if="!scene.lost" class="text-2xs text-subtle tabular-nums">{{ size }}</span>
            </div>
            <component
                :is="scene.sent.is === `no` || scene.sent.is === `failed` ? `button` : `div`"
                v-if="scene.to"
                :type="scene.sent.is === `no` || scene.sent.is === `failed` ? `button` : undefined"
                class="mx-1 mt-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs"
                :class="
                    scene.sent.is === `no`
                        ? `cursor-pointer text-muted hover:bg-overlay hover:text-content`
                        : scene.sent.is === `failed`
                          ? `cursor-pointer text-danger hover:bg-overlay`
                          : ``
                "
                v-tooltip.top="
                    scene.sent.is === `failed` && scene.sent.why !== ``
                        ? { title: t(`desktop.capture.whyNot`), quote: scene.sent.why }
                        : undefined
                "
                data-test="capture-sent"
                @click="(scene.sent.is === `no` || scene.sent.is === `failed`) && act(`send`)"
            >
                <SandboxLogo :size="18" :image="scene.to.image" :name="scene.to.name" />
                <span class="min-w-0 flex-1 truncate">{{ sent }}</span>
                <Icon v-if="isGoing" name="spinner" spin class="text-subtle" />
                <Icon v-else-if="scene.sent.is === `there`" name="check" class="text-success" />
                <Icon v-else :name="scene.sent.is === `failed` ? `refresh` : `arrow-right`" />
            </component>
            <div class="flex items-center gap-1 px-2 pt-1 pb-2" data-test="capture-acts">
                <button
                    v-for="press in presses"
                    :key="press.act"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: press.isOn })"
                    :disabled="press.isBusy || press.isOff"
                    :aria-label="press.words"
                    v-tooltip.top="press.words"
                    :data-test="`capture-act-${press.act}`"
                    @click="act(press.act)"
                >
                    <Icon :name="press.isBusy ? `spinner` : failed === press.act ? `exclamation-circle` : press.icon" :spin="press.isBusy === true" />
                </button>
            </div>
        </section>
    </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
    .capture-card {
        animation: capture-comes 220ms cubic-bezier(0.2, 0.9, 0.3, 1);
    }
    @keyframes capture-comes {
        from {
            opacity: 0;
            translate: 0 12px;
        }
    }
}
</style>
