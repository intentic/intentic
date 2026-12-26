<script setup lang="ts">
import { Icon, InfoHint, toneTint } from "@intentic/extension-ui";
import { t } from "./i18n.js";

// The (i) beside "Shared": the two ways a thing is shared, drawn as the road each link takes to whoever holds it. Live
// comes from this sandbox, which must be on; a Snapshot is an encrypted copy Intentic keeps, so the sandbox may sleep,
// and the key rides in the link. The atoms are the web app's explainer ones (explainerAtoms.ts), spelled here on the
// extension class surface since an extension imports nothing from the app.

const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
const BOX_FADED = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-dashed border-line px-1.5 py-0.5 text-2xs text-subtle`;
const BOX_GOOD = toneTint(
    `success`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
const LANE = `flex items-center gap-1 text-2xs font-medium text-subtle`;
const ARROW = `shrink-0 text-2xs text-subtle`;
</script>

<template>
    <InfoHint :label="t(`shared.shared`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`shared.explainer.title`) }}</p>

            <!-- One lane per way: where the link's contents come from, and who opens them. Each name sits on its chain's
                 first line, since a narrow card wraps the chain and a centred name would float between two lanes. -->
            <figure class="m-0 grid grid-cols-facts items-baseline gap-x-3 gap-y-3 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="LANE"><Icon name="server" />{{ t(`shared.live`) }}</span>
                <span class="flex flex-wrap items-center gap-1.5">
                    <span :class="BOX"><Icon name="sun" />{{ t(`shared.explainer.sandboxOn`) }}</span>
                    <span class="inline-flex items-center gap-1.5">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX_GOOD"><Icon name="link" />{{ t(`shared.explainer.linkHolder`) }}</span>
                    </span>
                </span>

                <span :class="LANE"><Icon name="cloud" />{{ t(`shared.snapshot`) }}</span>
                <span class="flex flex-wrap items-center gap-1.5">
                    <span :class="BOX_FADED"><Icon name="moon" />{{ t(`shared.explainer.sandboxOff`) }}</span>
                    <!-- Each arrow wraps with the step it points at, so a narrow card never ends a line on one. -->
                    <span class="inline-flex items-center gap-1.5">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX"><Icon name="lock" />{{ t(`shared.explainer.lockedCopy`) }}</span>
                    </span>
                    <span class="inline-flex items-center gap-1.5">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX_GOOD"><Icon name="key" />{{ t(`shared.explainer.linkHolder`) }}</span>
                    </span>
                </span>
            </figure>

            <span class="grid grid-cols-facts items-baseline gap-x-2 gap-y-1.5">
                <Icon name="eye-slash" class="text-subtle" />
                <span class="text-muted">{{ t(`shared.explainer.cannotRead`) }}</span>
                <Icon name="refresh" class="text-subtle" />
                <span class="text-muted">{{ t(`shared.explainer.update`) }}</span>
                <Icon name="share" class="text-subtle" />
                <span class="text-muted">{{ t(`shared.explainer.shareFrom`) }}</span>
            </span>
        </div>
    </InfoHint>
</template>
