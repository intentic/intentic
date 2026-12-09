<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../components/explainerAtoms";
import { sandboxFace } from "../../../models/messages/sandboxFace";

// The (i) beside "Blocked": a quiet block, drawn as a wall with a side each. A message from the blocked sandbox crosses
// it and is dropped here, and the answer it gets back reads as an accept, so on its side nothing changed (s2s-wire.ts:
// a blocked sender is never told). Then what Unblock does: the contact is removed (BlockedContacts calls
// removeContact), so it is forgotten and may ask again.

const t = useT();

const blocked = sandboxFace(`sample:blocked-explainer`);
const LINE = `h-px flex-1 bg-line-strong`;
// An arrow and the step it leads to, kept on one line.
const STEP = `flex items-center gap-1`;
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.contacts.blocked`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.blocked.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Its side, the wall, this side. -->
                <div class="grid grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] gap-x-2 gap-y-1.5">
                    <span :class="LANE">{{ t(`sandbox.messages.blocked.explainer.itSees`) }}</span>
                    <span class="row-span-3 bg-line-strong" aria-hidden="true" />
                    <span :class="LANE">{{ t(`sandbox.messages.blocked.explainer.here`) }}</span>

                    <!-- What it sends crosses the wall and is dropped. -->
                    <span class="flex min-w-0 items-center gap-1.5">
                        <Avatar :size="20" :src="blocked" />
                        <span :class="BOX"><Icon name="envelope" /></span>
                        <span :class="LINE" />
                    </span>
                    <span class="flex min-w-0 items-center gap-1.5">
                        <Icon name="arrow-right" :class="ARROW" class="-ms-1" />
                        <span :class="BOX_FADED"><Icon name="envelope" /></span>
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                            <Icon name="trash" class="shrink-0" /><span class="truncate">{{ t(`sandbox.messages.blocked.explainer.notKept`) }}</span>
                        </span>
                    </span>

                    <!-- What comes back reads as an accept, so nothing on its side says blocked. -->
                    <span class="flex min-w-0 items-center gap-1.5">
                        <span :class="BOX">
                            <Icon name="check" :class="toneInk(`success`)" />{{ t(`sandbox.messages.blocked.explainer.accepted`) }}
                        </span>
                        <Icon name="arrow-left" :class="ARROW" />
                        <span :class="LINE" />
                    </span>
                    <span class="flex items-center"><span :class="LINE" class="max-w-8" /></span>
                </div>

                <!-- Unblock: removed, so forgotten; it may ask again. Each arrow rides with the step it points at, so a
                     narrow card wraps a whole step rather than leaving an arrow at a line's end. -->
                <div class="mt-1 flex flex-wrap items-center gap-1 border-t border-line-subtle pt-2">
                    <span :class="BOX"><Icon name="unlock" />{{ t(`sandbox.messages.contacts.unblock`) }}</span>
                    <span :class="STEP">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX"><Icon name="eraser" />{{ t(`sandbox.messages.blocked.explainer.forgotten`) }}</span>
                    </span>
                    <span :class="STEP">
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX"><Icon name="send" />{{ t(`sandbox.messages.blocked.explainer.asksAgain`) }}</span>
                    </span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
