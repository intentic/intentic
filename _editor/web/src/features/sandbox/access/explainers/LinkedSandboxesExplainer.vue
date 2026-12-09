<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Linked sandboxes": a link drawn as a wire. Another of the owner's sandboxes on the left hands a task
// along it; the link's terms hang off the wire as a tag (the role its tasks wear, whether each waits for the owner, how
// many turns an hour); the task runs and lands in this sandbox on the right. Then the two ways a link is made: pairing
// from the other sandbox makes it, or one made here shows its token once, to paste over there
// (LinkedSandboxesSection.vue). A sample sandbox and sample terms, and the caption says so.

const t = useT();

// One of the link's terms, as a chip on the tag.
const TERM = `inline-flex min-w-0 items-center gap-1 rounded-sm bg-card px-1 py-0.5 text-[0.625rem] leading-none text-muted`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.linkedSandboxes.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.linkedSandboxes.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The wire: the other sandbox, a task on the link, this sandbox. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5">
                    <span class="flex flex-col items-center gap-0.5 rounded-md border border-line bg-card px-2 py-1.5 text-2xs text-content">
                        <Icon name="box" class="text-subtle" />
                        <!-- A sandbox's name, which no language translates. -->
                        <span class="font-mono">dev</span>
                    </span>
                    <span class="flex min-w-0 flex-col items-center gap-1">
                        <span :class="BOX"><Icon name="file" class="text-subtle" />{{ t(`sandbox.linkedSandboxes.aTask`) }}</span>
                        <span class="flex w-full items-center">
                            <span class="h-px flex-1 bg-line-strong" />
                            <Icon name="link" class="mx-1 text-2xs text-muted" />
                            <span class="h-px flex-1 bg-line-strong" />
                            <Icon name="arrow-right" :class="ARROW" />
                        </span>
                    </span>
                    <span class="flex flex-col gap-1 rounded-lg border border-line bg-card p-1.5 shadow-sm">
                        <span class="flex items-center gap-1 text-[0.625rem] font-medium leading-none text-subtle"
                            ><Icon name="box" />{{ t(`sandbox.linkedSandboxes.explainer.here`) }}</span
                        >
                        <span class="flex items-center gap-1 text-2xs text-content"
                            ><Icon name="play" class="text-subtle" />{{ t(`sandbox.linkedSandboxes.explainer.runs`) }}</span
                        >
                        <span :class="BOX_GOOD"><Icon name="check" />{{ t(`sandbox.linkedSandboxes.explainer.lands`) }}</span>
                    </span>
                </div>

                <!-- The terms hang off the link, a tag tied to the wire's middle: set here, held here. -->
                <div class="flex flex-col items-center">
                    <span class="-mt-1 h-2 w-px bg-line-strong" />
                    <span class="flex max-w-full flex-col items-center gap-1 rounded-md border border-dashed border-line-strong px-1.5 py-1">
                        <span :class="LANE">{{ t(`sandbox.linkedSandboxes.explainer.terms`) }}</span>
                        <span class="flex max-w-full flex-wrap justify-center gap-1">
                            <span :class="TERM"><Icon name="user" />{{ t(`sandbox.linkedSandboxes.explainer.role`) }}</span>
                            <span :class="TERM"><Icon name="check-square" />{{ t(`sandbox.linkedSandboxes.explainer.asksYou`) }}</span>
                            <span :class="TERM"><Icon name="clock" />{{ t(`sandbox.linkedSandboxes.explainer.rate`, { count: 20 }) }}</span>
                        </span>
                    </span>
                </div>

                <!-- How a link comes to be: made for you by pairing, or made here and shown once. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.linkedSandboxes.explainer.madeBy`) }}</span>
                    <div class="flex min-w-0 items-center gap-1.5">
                        <span :class="BOX"><Icon name="sitemap" />{{ t(`sandbox.linkedSandboxes.explainer.pairing`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted"
                            ><Icon name="sparkles" class="shrink-0 text-subtle" /><span class="truncate">{{
                                t(`sandbox.linkedSandboxes.explainer.madeForYou`)
                            }}</span></span
                        >
                    </div>
                    <!-- The token, shown once here, carried to the other sandbox to paste. -->
                    <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-muted">
                        <span :class="BOX"><Icon name="plus" />{{ t(`sandbox.linkedSandboxes.newLink`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX" class="font-mono tracking-wider"><Icon name="key" class="text-subtle" />••••</span>
                        <span class="flex items-center gap-1"
                            ><Icon name="eye" class="text-subtle" />{{ t(`sandbox.linkedSandboxes.explainer.shownOnce`) }}</span
                        >
                        <span class="flex items-center gap-1.5">
                            <Icon name="arrow-right" :class="ARROW" />
                            <span :class="BOX" class="font-mono"><Icon name="box" class="text-subtle" />dev</span>
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.linkedSandboxes.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
