<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { SECRET_MASK_MIN } from "@intentic/sandbox-contract/schemas/secrets";
import { computed } from "vue";
import { LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Too short to hide": why a short value reaches the model, drawn as a ruler and three sample lines. The
// ruler measures a six-character value against the floor (SECRET_MASK_MIN) that masks a value wherever it stands. The
// lines are what the model reads: the bare value goes through, and only where the text names a secret, after its name or
// as a web address's password, is it masked to its reference (output-cleaners short-secrets.mjs).

const t = useT();

// A sample value and what the masked lines read. Code, which no language translates; a mask is the reference the
// sandbox writes, kept in script so the template does not read its braces as its own.
const VALUE = `k9Lw2x`;
const MASK = `{{secret:DB}}`;

const LINES = computed(
    () =>
        [
            { key: `bare`, parts: [`echo `, VALUE, ``], masked: false },
            { key: `named`, parts: [`password=`, MASK, ``], masked: true },
            { key: `url`, parts: [`https://me:`, MASK, `@db`], masked: true },
        ] as const,
);

const CELL = `h-2.5 flex-1 rounded-xs`;
const REACHES = toneTint(`warning`, `soft`, `rounded-xs border px-0.5`);
const MASKED = toneTint(`success`, `soft`, `rounded-xs border px-0.5`);
</script>

<template>
    <InfoHint :label="t(`capabilities.secretTooShort.title`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`capabilities.secretTooShort.explainer.title`, { min: SECRET_MASK_MIN }) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The ruler: one cell a character, the value's six filled, the floor at the far end. -->
                <div class="flex items-center gap-2">
                    <code class="shrink-0 font-mono text-2xs text-content">{{ VALUE }}</code>
                    <span class="flex min-w-0 flex-1 gap-0.5" aria-hidden="true">
                        <span
                            v-for="cell in SECRET_MASK_MIN"
                            :key="cell"
                            :class="[CELL, cell <= VALUE.length ? toneTint(`warning`, `strong`, `border`) : `border border-dashed border-line`]"
                        />
                    </span>
                    <span class="flex shrink-0 items-center gap-1 text-[0.625rem] leading-none text-subtle"
                        ><Icon name="lock" />{{ SECRET_MASK_MIN }}+</span
                    >
                </div>

                <!-- What the model reads where the value turns up: three lines, each marked. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`capabilities.secretTooShort.explainer.modelReads`) }}</span>
                    <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
                        <template v-for="line in LINES" :key="line.key">
                            <code
                                class="min-w-0 truncate rounded-md border border-line bg-card px-1.5 py-0.5 font-mono text-[0.625rem] leading-4 text-content"
                                >{{ line.parts[0] }}<span :class="line.masked ? MASKED : REACHES">{{ line.parts[1] }}</span
                                >{{ line.parts[2] }}</code
                            >
                            <span v-if="line.masked" class="flex items-center gap-1 text-2xs text-muted"
                                ><Icon name="lock" :class="toneInk(`success`)" />{{ t(`capabilities.secretTooShort.explainer.masked`) }}</span
                            >
                            <span v-else class="flex items-center gap-1 text-2xs text-muted"
                                ><Icon name="eye" :class="toneInk(`warning`)" />{{ t(`capabilities.secretTooShort.explainer.reaches`) }}</span
                            >
                        </template>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`capabilities.secretTooShort.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
