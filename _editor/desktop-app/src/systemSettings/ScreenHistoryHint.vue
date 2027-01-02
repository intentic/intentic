<!-- What keeping the last minutes of the screen is: what came and went is still there to look at, and what never is. -->
<script setup lang="ts">
import { Icon, type IconName, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();

// Drawn as SettingHint.vue's card is, in the same classes.
const BOX = `inline-flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs`;
const NEVER = [
    [`lock`, `lock`],
    [`private`, `eye-slash`],
    [`passwords`, `key`],
    [`browsers`, `globe`],
] as const satisfies readonly (readonly [string, IconName])[];
// Five of them, and in the third the message nobody had the time to read.
const FRAMES = [1, 2, 3, 4, 5] as const;
const FLASH = 3;
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ t(`desktop.os.security.history.hint.does`) }}</p>
        <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
            <div class="flex items-center gap-1.5">
                <span
                    v-for="frame in FRAMES"
                    :key="frame"
                    :class="[
                        `flex aspect-video flex-1 items-center justify-center rounded-sm border text-2xs`,
                        frame === FLASH ? toneTint(`warning`, `strong`, `text-content`) : `border-line-subtle bg-canvas text-subtle`,
                    ]"
                >
                    <Icon v-if="frame === FLASH" name="exclamation-triangle" />
                </span>
            </div>
            <div class="flex justify-between text-2xs text-subtle">
                <span>{{ t(`desktop.os.security.history.hint.ago`) }}</span>
                <span>{{ t(`desktop.os.security.history.hint.now`) }}</span>
            </div>
            <span :class="`${BOX} self-start border-line-subtle text-content`">
                <Icon name="cpu" class="shrink-0 text-subtle" />{{ t(`desktop.os.security.history.hint.stays`) }}
            </span>
        </figure>
        <div class="flex flex-col gap-1.5">
            <span class="text-2xs text-subtle">{{ t(`desktop.os.security.history.hint.never`) }}</span>
            <div class="flex flex-wrap gap-1.5">
                <span v-for="[what, icon] in NEVER" :key="what" :class="`${BOX} border-dashed border-line text-subtle`">
                    <Icon :name="icon" class="shrink-0" />{{ t(`desktop.os.security.history.hint.${what}`) }}
                </span>
            </div>
        </div>
    </div>
</template>
