<script setup lang="ts">
import { Icon, InfoHint, toneTint } from "@intentic/extension-ui";
import { t } from "./i18n.js";

// The (i) beside "Shared conversations": what a stranger with the link gets. A chat drawn as its bubbles with one line
// across it, the moment it was shared: above the line is the public page, below it what was said since, private until
// Update moves the line down (the link stays, useShares.ts). The atoms are the web app's explainer ones
// (explainerAtoms.ts), spelled here on the extension class surface since an extension imports nothing from the app.

const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
const BOX_GOOD = toneTint(
    `success`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
const LANE = `text-2xs font-medium text-subtle`;

// A message as the chat draws it: theirs on one side, the agent's on the other; the widths stand in for its words.
const PUBLIC = [
    { side: `self-start`, width: `w-16`, fill: `bg-line-strong` },
    { side: `self-end`, width: `w-10`, fill: `bg-content/20` },
    { side: `self-start`, width: `w-12`, fill: `bg-line-strong` },
] as const;
const SINCE = [
    { side: `self-end`, width: `w-14` },
    { side: `self-start`, width: `w-10` },
] as const;
</script>

<template>
    <InfoHint :label="t(`sharedConversations.sharedConversations`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sharedConversations.explainer.title`) }}</p>

            <figure class="m-0 grid grid-cols-facts items-center gap-x-3 gap-y-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span :class="LANE" class="flex items-center gap-1"><Icon name="globe" />{{ t(`sharedConversations.explainer.anyone`) }}</span>
                <span class="flex w-full max-w-40 min-w-0 flex-col gap-1">
                    <span
                        v-for="(bubble, index) in PUBLIC"
                        :key="index"
                        class="h-2.5 rounded-full"
                        :class="[bubble.side, bubble.width, bubble.fill]"
                    />
                </span>

                <!-- The moment it was shared, across the whole chat; Update carries it down to now. -->
                <span class="col-span-2 flex min-w-0 items-center gap-1.5">
                    <span :class="BOX_GOOD"><Icon name="pin" />{{ t(`sharedConversations.explainer.shared`) }}</span>
                    <span class="h-px min-w-4 flex-1 bg-content/40" />
                    <span :class="BOX"><Icon name="refresh" />{{ t(`sharedConversations.update`) }}</span>
                    <Icon name="arrow-down" class="shrink-0 text-2xs text-subtle" />
                </span>

                <span :class="LANE" class="flex items-center gap-1"><Icon name="lock" />{{ t(`sharedConversations.explainer.private`) }}</span>
                <span class="flex w-full max-w-40 min-w-0 flex-col gap-1">
                    <span
                        v-for="(bubble, index) in SINCE"
                        :key="index"
                        class="h-2.5 rounded-full border border-dashed border-subtle"
                        :class="[bubble.side, bubble.width]"
                    />
                </span>
            </figure>

            <span class="grid grid-cols-facts items-baseline gap-x-2 gap-y-1.5">
                <Icon name="eye" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedConversations.explainer.readOnly`) }}</span>
                <Icon name="link" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedConversations.explainer.sameLink`) }}</span>
                <Icon name="pointer" class="text-subtle" />
                <span class="text-muted">{{ t(`sharedConversations.explainer.shareFrom`) }}</span>
            </span>
        </div>
    </InfoHint>
</template>
