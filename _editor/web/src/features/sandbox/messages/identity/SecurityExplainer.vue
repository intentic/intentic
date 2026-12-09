<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { BOX, BOX_FADED, LANE } from "../../../../components/explainerAtoms";
import { sandboxFace } from "../../../../models/messages/sandboxFace";

// The (i) beside "Security": who holds what. A message leaves this sandbox signed and sealed with its key, reaches a
// contact that pinned that key, and passes the platform, which holds none of it. Then the recovery key's one job, as a
// timeline: the disk is lost, the recovery key kept off the sandbox is pasted, the identity is back (RecoveryKey: a new
// key vouched for by the recovery key, every contact told).

const t = useT();

const contact = sandboxFace(`sample:security-explainer-contact`);

// A stop on the recovery timeline: its glyph on a plate that sits on the line, its words under it.
const STOP = `relative z-10 grid size-6 place-items-center rounded-full border bg-card text-2xs`;
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.security.about`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.security.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The message's way: this sandbox to the contact, over the platform. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1">
                    <span :class="BOX"><Icon name="key" :class="toneInk(`primary`)" />{{ t(`sandbox.messages.security.explainer.here`) }}</span>
                    <span class="flex min-w-0 items-center gap-1">
                        <span class="h-px flex-1 bg-line-strong" />
                        <!-- The envelope with its seal: a lock where the flap closes. -->
                        <span :class="toneTint(`primary`, `soft`, `relative grid size-6 shrink-0 place-items-center rounded-md border text-xs`)">
                            <Icon name="envelope" :class="toneInk(`primary`)" />
                            <span
                                class="absolute -bottom-1 -right-1 grid size-3.5 place-items-center rounded-full border border-line bg-card text-[0.5rem] text-content"
                            >
                                <Icon name="lock" />
                            </span>
                        </span>
                        <span class="h-px flex-1 bg-line-strong" />
                        <Icon name="arrow-right" class="shrink-0 text-2xs text-subtle" />
                    </span>
                    <span :class="BOX"> <Avatar :size="14" :src="contact" />{{ t(`sandbox.messages.security.explainer.contact`) }} </span>
                    <span class="text-center text-[0.625rem] leading-tight text-subtle">{{ t(`sandbox.messages.security.explainer.mine`) }}</span>
                    <span class="text-center text-[0.625rem] leading-tight text-subtle">{{ t(`sandbox.messages.security.explainer.sealed`) }}</span>
                    <span class="flex items-center justify-center gap-0.5 text-[0.625rem] leading-tight text-subtle">
                        <Icon name="pin" class="shrink-0" />{{ t(`sandbox.messages.security.explainer.pins`) }}
                    </span>
                    <!-- The platform carries it and can neither read nor sign: it has no key. -->
                    <span :class="BOX_FADED" class="col-start-2 justify-self-center">
                        <Icon name="server" />{{ t(`sandbox.messages.security.explainer.platform`) }}
                        <span class="flex items-center gap-0.5 text-subtle">
                            <Icon name="eye-slash" />{{ t(`sandbox.messages.security.explainer.noKey`) }}
                        </span>
                    </span>
                </div>

                <!-- The recovery key's one job, left to right. -->
                <div class="mt-1 flex flex-col gap-2 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.messages.security.explainer.lost`) }}</span>
                    <div class="relative grid grid-cols-3 gap-1">
                        <span class="absolute inset-x-[16%] top-3 h-px bg-line-strong" aria-hidden="true" />
                        <span class="flex min-w-0 flex-col items-center gap-1 text-center">
                            <span :class="[STOP, toneInk(`danger`)]" class="border-line"><Icon name="database" /></span>
                            <span class="text-2xs leading-tight text-content">{{ t(`sandbox.messages.security.explainer.diskLost`) }}</span>
                        </span>
                        <span class="flex min-w-0 flex-col items-center gap-1 text-center">
                            <span :class="[STOP, toneInk(`primary`)]" class="border-line"><Icon name="key" /></span>
                            <span class="text-2xs leading-tight text-content">{{ t(`sandbox.messages.recovery.key`) }}</span>
                            <span class="text-[0.625rem] leading-tight text-subtle">{{ t(`sandbox.messages.security.explainer.keptOff`) }}</span>
                        </span>
                        <span class="flex min-w-0 flex-col items-center gap-1 text-center">
                            <span :class="toneTint(`success`, `strong`, STOP)"><Icon name="check" /></span>
                            <span class="text-2xs leading-tight text-content">{{ t(`sandbox.messages.security.explainer.back`) }}</span>
                        </span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
