<script setup lang="ts">
import { phonePairingCode, phonePairingLink, watchPairingLink } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import { Button, Code, formatElapsed, Notice, useDevice, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";
import { renderSVG } from "uqr";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { nativePairsPhone } from "../../../app/environments/nativeApp";
import { PHONE_DOOR, usePeerConnect } from "../../../models/sandbox/devices/usePeerConnect";
import type { GrantChip } from "../../../models/capabilities/grants";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import GrantChips from "../../../components/GrantChips.vue";
import PairingFrame from "./PairingFrame.vue";
import { wakeOutcome } from "./phoneWake";

// "Connect this phone" for a phone-kind capability: a QR code the phone's camera scans, which opens the Intentic Device
// app on its pairing screen (or the page offering the app, on a phone without it). On the phone itself the same link
// is a button; in the Android app that carries the phone's side itself (`nativePairsPhone`), it pairs this very phone
// there, with no other app to get. The code is drawn here, in the page: it carries a live pairing token, so it never
// goes to a QR service.
// Once the phone checks in, the session makes it wakeable (phoneWake.ts), so the agent can reach it while it sleeps.
// A Wear OS watch has no camera: its code is a watch link, scanned by the phone beside it, whose app sends it on.
//
// Drawn, not told (2026-12-14: the owner found it "heavily overloaded with texts"): the steps as a three-glyph flow
// beside the code, its lifetime as a bar draining under it, the wait as a pulse, and what the agent may do as the same
// chips a computer's access draws (GrantChips.vue).

const t = useT();

// `inline`: drawn under the phone's own row rather than as a dialog (PairingFrame).
const props = defineProps<{ visible: boolean; id: string; install: string; grants: readonly GrantChip[]; platform?: string; inline?: boolean }>();
const emit = defineEmits<{ (event: "update:visible", value: boolean): void; (event: "connected"): void }>();

const { peerFor, pairToken, pairExpiresAt, minting, error, rosterNotice, connect, refresh, close } = usePeerConnect(PHONE_DOOR);
const { daemonUrl } = useSandbox();
const { mobile } = useDevice();

const phone = computed(() => peerFor(props.id));
const online = computed(() => phone.value?.online === true);
const pairing = computed(() => {
    const url = daemonUrl.value ?? ``;
    return url === `` || pairToken.value === undefined ? undefined : { url, token: pairToken.value };
});
const forWatch = computed(() => props.platform === `wearos`);
// A watch's code still goes through Intentic Device on the phone, which sends it on; only a phone's pairs in the app.
const pairsHere = computed(() => !forWatch.value && nativePairsPhone());
const link = computed(() => (pairing.value === undefined ? `` : forWatch.value ? watchPairingLink(pairing.value) : phonePairingLink(pairing.value)));
const code = computed(() => (pairing.value === undefined ? `` : phonePairingCode(pairing.value)));
// Drawn as an SVG string from the link alone, black on white whatever the theme: a camera reads dark-on-light, and a
// code drawn light-on-dark in dark mode is one many phones will not scan.
const qr = computed(() => (link.value === `` ? `` : renderSVG(link.value, { border: 2, whiteColor: `#ffffff`, blackColor: `#000000` })));
const showCode = ref(false);

// What the reader does, in order, each a glyph and a few words. The app's link rides the step it is needed for: on a
// phone, opening the scanned link (the page it lands on offers the app too); on a watch, installing it there first.
interface Step {
    readonly icon: IconName;
    readonly label: string;
    readonly link?: { readonly href: string; readonly label: string };
}
const steps = computed<Step[]>(() => {
    const app = props.install === `` ? undefined : { href: props.install, label: t(`capabilities.phoneConnectDialog.getApp`) };
    return forWatch.value
        ? [
              { icon: `download`, label: t(`capabilities.phoneConnectDialog.watchStepInstall`), ...(app && { link: app }) },
              { icon: `camera`, label: t(`capabilities.phoneConnectDialog.watchStepScan`) },
              { icon: `check`, label: t(`capabilities.phoneConnectDialog.watchStepConfirm`) },
          ]
        : [
              { icon: `camera`, label: t(`capabilities.phoneConnectDialog.stepScan`) },
              { icon: `android`, label: t(`capabilities.phoneConnectDialog.stepOpen`), ...(app && { link: app }) },
              { icon: `check`, label: t(`capabilities.phoneConnectDialog.stepConfirm`) },
          ];
});

// The code's lifetime, drawn as a bar that drains under it; at zero the code fades and offers a fresh one in its place.
const now = useNow(() => pairExpiresAt.value !== undefined && !online.value);
const lifetime = ref<number | undefined>(undefined);
watch(pairExpiresAt, (at) => {
    lifetime.value = at === undefined ? undefined : Math.max(1, at - Date.now());
});
const msLeft = computed(() => (pairExpiresAt.value === undefined ? undefined : Math.max(0, pairExpiresAt.value - now.value)));
const expired = computed(() => msLeft.value === 0);
const remaining = computed(() => (msLeft.value === undefined || lifetime.value === undefined ? 1 : Math.min(1, msLeft.value / lifetime.value)));

const wake = computed(() => phone.value === undefined ? undefined : wakeOutcome(phone.value));

// Opening mints; closing forgets. A pairing left live in a closed tab is a credential nobody is watching. Drawn under
// a row, the panel opens as it mounts and goes when it unmounts, so both ends are watched for.
watch(
    () => props.visible,
    async (visible, was) => {
        if (!visible) {
            showCode.value = false;
            if (was === true) {
                close();
            }
            return;
        }
        // The roster the pairing is confirmed against is read afresh, not taken from what was cached.
        void refresh();
        await connect(props.id);
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    if (props.visible) {
        close();
    }
});

watch(online, (isOnline) => {
    if (isOnline) {
        emit(`connected`);
    }
});
</script>

<template>
    <PairingFrame :open="visible" :inline="inline" :header="t(`capabilities.words.connect`, { id })" @update:open="emit(`update:visible`, $event)">
        <div class="flex flex-col gap-5">
            <!-- Said beside whatever the pairing shows, not as a link in its chain: placed inside it, it cut the chain in two, and
                 "preparing" showed under a refusal and the command under "connected". -->
            <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
            <Notice v-if="online" tone="success">
                <span class="flex flex-col gap-1">
                    <span>
                        <b>{{ id }}</b> {{ t(`capabilities.phoneConnectDialog.connected`) }}
                    </span>
                    <span v-if="wake === `ready` || phone?.wake === `ready`" class="text-xs text-muted">{{
                        t(`capabilities.phoneConnectDialog.wakeReady`)
                    }}</span>
                    <span v-else-if="wake === `unavailable` || phone?.wake === `none`" class="text-xs text-muted">{{
                        t(`capabilities.phoneConnectDialog.wakeUnavailable`)
                    }}</span>
                    <span v-else-if="wake === `failed`" class="text-xs text-warning">{{ t(`capabilities.phoneConnectDialog.wakeFailed`) }}</span>
                </span>
            </Notice>

            <Notice v-else-if="error" tone="danger">{{ error }}</Notice>

            <div v-else-if="link === ``" class="text-muted">
                {{ t(`capabilities.words.preparingOneTimeConnection`) }}
            </div>

            <!-- On the phone itself there is nothing to scan: the same link opens the app (which, for a watch, sends it on). -->
            <div v-else-if="mobile" class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <a :href="link">
                    <Button
                        tier="accent"
                        size="small"
                        :label="
                            forWatch
                                ? t(`capabilities.phoneConnectDialog.watchOpenOnThisPhone`)
                                : pairsHere
                                  ? t(`capabilities.phoneConnectDialog.connectThisPhone`)
                                  : t(`capabilities.phoneConnectDialog.openOnThisPhone`)
                        "
                    />
                </a>
                <a v-if="install !== `` && !pairsHere" :href="install" target="_blank" rel="noreferrer" class="text-xs text-muted underline hover:text-content">{{
                    t(`capabilities.phoneConnectDialog.getApp`)
                }}</a>
            </div>

            <div v-else class="flex flex-wrap items-start gap-x-8 gap-y-4" data-phone-pairing>
                <div class="flex w-44 shrink-0 flex-col gap-2">
                    <div class="relative">
                        <!-- eslint-disable-next-line vue/no-v-html -- an SVG drawn here from the link alone, no outside markup -->
                        <div
                            class="size-44 rounded-md bg-white p-1 transition-opacity [&>svg]:size-full"
                            :class="expired ? `opacity-10` : ``"
                            role="img"
                            :aria-label="forWatch ? t(`capabilities.phoneConnectDialog.watchQrLabel`) : t(`capabilities.phoneConnectDialog.qrLabel`)"
                            v-html="qr"
                        />
                        <div v-if="expired" class="absolute inset-0 grid place-items-center">
                            <Button tier="accent" size="small" :label="t(`capabilities.phoneConnectDialog.newCode`)" :loading="minting" @click="void connect(id)">
                                <template #icon><Icon name="refresh" /></template>
                            </Button>
                        </div>
                    </div>
                    <!-- The code's single use and ten minutes, as a bar that drains rather than a sentence. -->
                    <div
                        v-if="msLeft !== undefined && !expired"
                        class="flex items-center gap-2 text-2xs text-subtle tabular-nums"
                        :title="t(`capabilities.phoneConnectDialog.singleUse`)"
                        data-pair-expiry
                    >
                        <span class="h-0.5 flex-1 overflow-hidden rounded-full bg-line">
                            <span class="block h-full rounded-full bg-accent/70 transition-[width] duration-1000 ease-linear" :style="{ width: `${remaining * 100}%` }" />
                        </span>
                        <span>{{ formatElapsed(Math.ceil(msLeft / 1000)) }}</span>
                    </div>
                </div>

                <div class="flex min-w-56 flex-1 flex-col gap-4">
                    <ol class="flex flex-col" data-pair-steps>
                        <li v-for="(step, index) in steps" :key="step.icon" class="flex gap-3">
                            <span class="flex flex-col items-center">
                                <span class="grid size-8 shrink-0 place-items-center rounded-full bg-content/8 text-accent">
                                    <Icon :name="step.icon" />
                                </span>
                                <span v-if="index < steps.length - 1" class="min-h-3 w-px flex-1 bg-line" aria-hidden="true" />
                            </span>
                            <span class="flex min-h-8 flex-1 flex-wrap items-center gap-x-3 pb-3">
                                <span class="text-sm text-content">{{ step.label }}</span>
                                <a
                                    v-if="step.link"
                                    :href="step.link.href"
                                    target="_blank"
                                    rel="noreferrer"
                                    class="inline-flex items-center gap-1 text-xs text-muted hover:text-content"
                                >
                                    <Icon name="download" class="text-2xs" />{{ step.link.label }}
                                </a>
                            </span>
                        </li>
                    </ol>
                    <!-- A lapsed code is neither waited on nor offered for pasting: the fresh one replaces both. -->
                    <template v-if="!expired">
                        <p class="flex items-center gap-2 text-xs text-muted" role="status">
                            <span class="size-1.5 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden="true" />
                            {{ forWatch ? t(`capabilities.phoneConnectDialog.waitingWatch`) : t(`capabilities.phoneConnectDialog.waiting`) }}
                        </p>
                        <button type="button" class="self-start text-2xs text-subtle underline hover:text-content" @click="showCode = !showCode">
                            {{ t(`capabilities.phoneConnectDialog.cantScan`) }}
                        </button>
                        <Code v-if="showCode" :code="code" :wrap="true" />
                    </template>
                </div>
            </div>

            <div class="flex flex-col gap-2">
                <span class="text-xs text-muted">{{ t(`capabilities.phoneConnectDialog.agentMay`) }}</span>
                <GrantChips :chips="grants" />
            </div>
        </div>

        <template #footer>
            <Button
                :label="online ? t(`ui.action.done`) : t(`ui.action.close`)"
                :tier="online ? `accent` : `quiet`"
                :size="inline ? `small` : undefined"
                @click="emit(`update:visible`, false)"
            />
        </template>
    </PairingFrame>
</template>
