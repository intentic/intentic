<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/extension-ui";
import { t } from "./i18n.js";

// The (i) beside "Imports that reach up a layer": what the package's boundary check does with one. Three sample layers
// stacked as the view stacks them, lowest at the bottom, and the imports out of the middle one between them: down is
// always fine, up is refused, and up again is let through only when it is on the check's baseline (layerModel.ts,
// _tools/checks/lib/layers.mjs). The atoms are the web app's explainer ones (explainerAtoms.ts), spelled here on the
// extension class surface since an extension imports nothing from the app. Directory names are literal.

const LANE = `text-2xs font-medium text-subtle`;
const BOX_FADED = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-dashed border-line px-1.5 py-0.5 text-2xs text-subtle`;

// A layer: a band with its directory, and which end of the stack it is.
const BAND = `flex items-center justify-between gap-2 rounded-md border border-line bg-card px-2 py-1.5`;
const DIR = `inline-flex items-center gap-1 font-mono text-2xs text-content`;
const END = `text-3xs text-subtle`;
// An import between two bands, set in the gap it crosses.
const HOP = `flex min-w-0 items-center gap-1 text-2xs`;
const MIDDLE = toneTint(`info`, `soft`, `flex items-center justify-between gap-2 rounded-md border px-2 py-1.5`);
</script>

<template>
    <InfoHint :label="t(`dependenciesView.inside.upward`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`dependenciesView.inside.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-1 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="BAND">
                    <span :class="DIR"><Icon name="folder" class="text-subtle" />ui/</span>
                    <span :class="END">{{ t(`dependenciesView.inside.explainer.higher`) }}</span>
                </span>

                <!-- Up out of the middle layer: the one the check refuses, and the one its baseline lets stand. -->
                <span class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-0.5">
                    <span :class="[HOP, toneInk(`danger`)]">
                        <Icon name="arrow-up" /><Icon name="times" />{{ t(`dependenciesView.inside.explainer.refused`) }}
                    </span>
                    <span :class="HOP" class="text-muted">
                        <Icon name="arrow-up" class="text-subtle" />
                        <span :class="BOX_FADED"><Icon name="list-check" />{{ t(`dependenciesView.inside.explainer.onBaseline`) }}</span>
                        <Icon name="check" :class="toneInk(`success`)" />
                    </span>
                </span>

                <span :class="MIDDLE">
                    <span :class="DIR"><Icon name="folder-open" class="text-subtle" />models/</span>
                    <span :class="LANE">{{ t(`dependenciesView.inside.explainer.importer`) }}</span>
                </span>

                <!-- Down: its own layer or any below is always allowed. -->
                <span class="flex items-center px-3 py-0.5">
                    <span :class="HOP" class="text-muted">
                        <Icon name="arrow-down" class="text-subtle" /><Icon name="check" :class="toneInk(`success`)" />{{
                            t(`dependenciesView.inside.explainer.allowed`)
                        }}
                    </span>
                </span>

                <span :class="BAND">
                    <span :class="DIR"><Icon name="folder" class="text-subtle" />lib/</span>
                    <span :class="END">{{ t(`dependenciesView.inside.explainer.lower`) }}</span>
                </span>
                <figcaption class="mt-1 text-2xs text-subtle">{{ t(`dependenciesView.inside.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
