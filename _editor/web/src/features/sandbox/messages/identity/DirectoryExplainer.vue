<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../../components/explainerAtoms";
import { sandboxFace } from "../../../../models/messages/sandboxFace";

// The (i) beside "Directory": who can reach this sandbox with the switch off and on, drawn as two lanes each led by the
// switch itself. Off, as every sandbox starts, only someone holding its address can ask; strangers cannot find it.
// Listed, anyone with a sandbox finds it by searching, and the searcher's sandbox checks the card at this sandbox's own
// address before showing it (s2s-directory.ts: a card the address contradicts is never a hit).

const t = useT();

// The same sample face and address the Profile card draws.
const face = sandboxFace(`sample:profile-explainer`);

const SWITCH = `inline-flex h-3 w-5 shrink-0 items-center rounded-full p-px`;
const KNOB = `size-2.5 rounded-full bg-card shadow-sm`;
// A line that ends in what it reaches, or in a cross.
const WIRE = `flex min-w-6 flex-1 items-center gap-1`;
const LINE = `h-px flex-1 bg-line-strong`;
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.listing.about`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.listing.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Off: the address is the only way in. -->
                <span class="flex items-center gap-1.5">
                    <span :class="SWITCH" class="bg-line-strong"><span :class="KNOB" /></span>
                    <span :class="LANE">{{ t(`sandbox.messages.listing.explainer.off`) }}</span>
                </span>
                <div class="grid grid-cols-[auto_minmax(0,1fr)_1.5rem] items-center gap-x-1.5 gap-y-1">
                    <span :class="BOX"><Icon name="link" />{{ t(`sandbox.messages.listing.explainer.hasAddress`) }}</span>
                    <span :class="WIRE"><span :class="LINE" /><Icon name="arrow-right" :class="ARROW" /></span>
                    <Avatar :size="20" :src="face" />
                    <span :class="BOX_FADED" class="line-through">
                        <Icon name="users" />{{ t(`sandbox.messages.listing.explainer.strangers`) }}
                    </span>
                    <span :class="WIRE">
                        <span class="h-px flex-1 border-t border-dashed border-line-strong" /><Icon name="times" :class="ARROW"
                    /></span>
                    <span />
                </div>

                <!-- Listed: found by a search, and checked at its own address on the way. -->
                <span class="mt-1 flex items-center gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="SWITCH" class="justify-end bg-primary-fill"><span :class="KNOB" /></span>
                    <span :class="LANE">{{ t(`sandbox.messages.listing.explainer.on`) }}</span>
                </span>
                <div class="grid grid-cols-[auto_minmax(0,1fr)_1.5rem] items-center gap-x-1.5 gap-y-1">
                    <span :class="BOX"><Icon name="users" />{{ t(`sandbox.messages.listing.explainer.anyone`) }}</span>
                    <span :class="WIRE">
                        <span :class="LINE" />
                        <span
                            class="inline-flex min-w-0 items-center gap-1 rounded-full border border-line bg-card px-1.5 text-[0.625rem] leading-4 text-muted"
                        >
                            <Icon name="search" class="shrink-0" /><span class="truncate">{{ t(`sandbox.messages.listing.explainer.query`) }}</span>
                        </span>
                        <span :class="LINE" />
                        <Icon name="arrow-right" :class="ARROW" />
                    </span>
                    <Avatar :size="20" :src="face" />
                    <!-- Under the result: the check every searcher makes. An address, which no language translates. -->
                    <span :class="toneInk(`success`)" class="col-span-3 flex min-w-0 items-center justify-end gap-1 text-2xs">
                        <Icon name="check" class="shrink-0" />
                        <span class="truncate">{{ t(`sandbox.messages.listing.explainer.checkedAt`) }}</span>
                        <span class="shrink-0 font-mono">ada.example</span>
                    </span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
