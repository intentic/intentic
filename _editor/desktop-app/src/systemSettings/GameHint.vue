<!-- The card on the name of a setting for games (Row.vue `#hint`): what it does in a few words, then what it brings and what
     it takes, since every one of them takes something. -->
<script setup lang="ts">
import { Icon, type IconName, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const t = useT();
const { of } = defineProps<{ of: keyof typeof ICONS }>();

// The editor's cards draw with _editor/web's explainerAtoms; this window cannot import from there, so what it needs is
// restated here in the same classes (as in BackgroundExplainer.vue).
const BOX = `inline-flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs`;
const BRINGS = toneTint(`success`, `strong`, `${BOX} text-content`);
const TAKES = `${BOX} border-dashed border-line text-subtle`;

const ICONS = {
    priority: [`cpu`, `box`],
    fullPower: [`bolt`, `volume-up`],
    boost: [`bolt`, `cpu`],
    splitLocks: [`gamepad`, `box`],
    hdmi: [`volume-up`, `bolt`],
    bluetooth: [`gamepad`, `battery`],
    ertm: [`gamepad`, `bluetooth`],
    adaptiveSync: [`desktop`, `eye`],
    tearing: [`clock`, `desktop`],
} as const satisfies Record<string, readonly [IconName, IconName]>;

const icons = computed(() => ICONS[of]);
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ t(`desktop.os.games.hint.${of}.does`) }}</p>
        <figure class="m-0 flex flex-col items-start gap-1.5 rounded-lg border border-line-subtle bg-canvas/60 p-3">
            <span :class="BRINGS"><Icon :name="icons[0]" class="shrink-0 text-subtle" />{{ t(`desktop.os.games.hint.${of}.brings`) }}</span>
            <span :class="TAKES"><Icon :name="icons[1]" class="shrink-0" />{{ t(`desktop.os.games.hint.${of}.takes`) }}</span>
        </figure>
    </div>
</template>
