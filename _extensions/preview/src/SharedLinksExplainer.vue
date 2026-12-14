<script setup lang="ts">
import { Icon, InfoHint, toneTint } from "@intentic/extension-ui";
import { t } from "./i18n.js";

// The (i) beside "Shared links": where the link's contents live, drawn as the path they take. The sandbox hands an
// encrypted copy to Intentic and can then go off; the key rides in the link itself, so Intentic keeps what it cannot
// read and whoever holds the link opens it. The atoms are SharedExplainer's, the web app's explainer ones spelled on the
// extension class surface.

const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
const BOX_FADED = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-dashed border-line px-1.5 py-0.5 text-2xs text-subtle`;
const BOX_GOOD = toneTint(
    `success`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
const ARROW = `shrink-0 text-2xs text-subtle`;
</script>

<template>
    <InfoHint :label="t(`sharedLinks.sharedLinks`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sharedLinks.explainer.title`) }}</p>

            <!-- The copy's road: from the sandbox, which may then sleep, to a locked copy, to whoever has the link (and its key). -->
            <figure class="m-0 flex flex-wrap items-center gap-1.5 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="BOX_FADED"><Icon name="moon" />{{ t(`sharedLinks.explainer.sandboxOff`) }}</span>
                <!-- Each arrow wraps with the step it points at, so a narrow card never ends a line on one. -->
                <span class="inline-flex items-center gap-1.5">
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="BOX"><Icon name="lock" />{{ t(`sharedLinks.explainer.lockedCopy`) }}</span>
                </span>
                <span class="inline-flex items-center gap-1.5">
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="BOX_GOOD"><Icon name="key" />{{ t(`sharedLinks.explainer.linkHolder`) }}</span>
                </span>
            </figure>

            <span class="grid grid-cols-facts items-baseline gap-x-2 gap-y-1.5">
                <Icon name="eye-slash" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedLinks.explainer.cannotRead`) }}</span>
                <Icon name="refresh" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedLinks.explainer.snapshot`) }}</span>
                <Icon name="trash" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedLinks.explainer.stop`) }}</span>
            </span>
        </div>
    </InfoHint>
</template>
