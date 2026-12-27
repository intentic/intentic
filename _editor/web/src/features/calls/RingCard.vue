<!-- Calls that ring here, one under another: who, and the presses that answer or turn away. -->
<script setup lang="ts">
import type { LiveCall } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { declineCall, joinCall, useCalls } from "../../models/calls/useCalls";
import { sandboxAvatar } from "../../models/messages/sandboxFace";
import { useContacts } from "../../models/messages/useMessages";

const t = useT();
const { rings, served } = useCalls();
const { contacts } = useContacts(served);
const faceOf = (call: LiveCall): ReturnType<typeof sandboxAvatar> => sandboxAvatar(contacts.value.find((each) => each.id === call.contact)?.fingerprint, call.contact);
// The sandbox it comes from, where its caller is not simply called the same.
const from = (call: LiveCall): string | undefined => {
    const name = contacts.value.find((each) => each.id === call.contact)?.name ?? call.seats.find((seat) => seat.state === `in`)?.sandbox;
    return name === call.by ? undefined : name;
};
const answer = (call: LiveCall, video: boolean): void => {
    const sandbox = activeSandboxId.value;
    if (sandbox !== undefined) {
        void joinCall(sandbox, call, video);
    }
};
const decline = (call: LiveCall): void => {
    const sandbox = activeSandboxId.value;
    if (sandbox !== undefined) {
        void declineCall(sandbox, call);
    }
};
</script>

<template>
    <div class="flex w-full flex-col divide-y divide-line-subtle sm:w-96">
        <section v-for="call in rings" :key="call.id" class="flex flex-col gap-4 p-4" :data-ring="call.id">
            <div class="flex items-center gap-3">
                <span class="relative flex shrink-0">
                    <span class="absolute inset-1.5 animate-ping rounded-full bg-primary-500/50 [animation-duration:1.5s] motion-reduce:hidden" aria-hidden="true" />
                    <Avatar :size="44" :name="call.by" v-bind="faceOf(call)" class="relative" aria-hidden="true" />
                </span>
                <div class="flex min-w-0 flex-col">
                    <p class="truncate text-base font-semibold text-content">{{ call.by }}</p>
                    <p v-if="from(call) !== undefined" class="truncate text-sm text-muted">{{ from(call) }}</p>
                </div>
                <Icon :name="call.video ? `video` : `phone`" class="ml-auto shrink-0 self-start text-muted" :label="call.video ? t(`calls.videoCall`) : t(`calls.voiceCall`)" />
            </div>
            <div class="flex items-center justify-end gap-2">
                <Button tier="quiet" tone="danger" thumb :label="t(`calls.decline`)" data-ring-decline @click="decline(call)" />
                <Button v-if="call.video" tier="boring" thumb :label="t(`calls.voiceOnly`)" data-ring-voice @click="answer(call, false)" />
                <Button tier="accent" thumb :label="t(`calls.answer`)" data-ring-answer @click="answer(call, call.video)" />
            </div>
        </section>
    </div>
</template>
