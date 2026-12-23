<script setup lang="ts">
import { WEBEXT_PAIR_MESSAGE, WEBEXT_PAIRED_MESSAGE, webextPairingCode } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { Button, Code, Icon, Notice } from "@intentic/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { openDesktopLink } from "../../../app/environments/desktop";
import { desktopBrowserPairLink, desktopPairsBrowser } from "../../../app/environments/pairing/desktopPairing";
import { usePeerConnect, WEBEXT_DOOR } from "../../../models/sandbox/devices/usePeerConnect";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useT } from "@intentic/ui/i18n";
import PairingFrame from "./PairingFrame.vue";

// "Connect this browser" for a webext-kind capability: hands over a code to paste into a browser this tab may not
// run in. Site access stays a separate, per-site decision made later in the extension. The code also posts on this
// window so an installed extension can pick it up without copying; either way still needs a click in its popup.

// `install` is empty when the tile named no store listing (unlisted build, hand-added family); the link is then
// omitted.
const t = useT();

// `inline`: drawn under the browser's own row rather than as a dialog (PairingFrame).
const props = defineProps<{ visible: boolean; id: string; install: string; permissions: string; inline?: boolean }>();
const emit = defineEmits<{ (event: "update:visible", value: boolean): void; (event: "connected"): void }>();

const { peerFor, pairToken, minting, error, rosterNotice, connect, refresh, close } = usePeerConnect(WEBEXT_DOOR);
const { daemonUrl, active } = useSandbox();

const browser = computed(() => peerFor(props.id));
const online = computed(() => browser.value?.online === true);
const code = computed(() => {
    const url = daemonUrl.value ?? ``;
    // The sandbox's name rides along, so an extension paired with several lists this one by it rather than by its host.
    return url === `` || pairToken.value === undefined ? `` : webextPairingCode({ url, token: pairToken.value, name: active.value?.name });
});

// INSIDE THE DESKTOP APP, THE BROWSER THIS COMPUTER ALREADY HAS (2026-12-22): Intentic Browser takes the same code by a
// link and asks the reader there before it uses it, so there is nothing to install or paste. The extension stays below, for
// any other browser.
const pairsHere = desktopPairsBrowser();
// Pressed for this code; a fresh one (the dialog reopened) is offered again.
const sentHere = ref<string>();
const pairHere = (): void => {
    sentHere.value = code.value;
    openDesktopLink(desktopBrowserPairLink(code.value, active.value?.id));
};

// Whether an installed extension answered; undefined (not yet offered) differs from false (nothing answered).
const extensionHere = ref<boolean | undefined>(undefined);
// Extension answers on this window; one listener per offer, removed on close so a stale one can't mark a later
// attempt.
let listener: ((event: MessageEvent) => void) | undefined;
const forgetOffer = (): void => {
    extensionHere.value = undefined;
    if (listener !== undefined) {
        window.removeEventListener(`message`, listener);
        listener = undefined;
    }
};
const offer = (): void => {
    if (code.value === ``) {
        return;
    }
    forgetOffer();
    listener = (event: MessageEvent) => {
        if (event.source === window && (event.data as { type?: unknown } | undefined)?.type === WEBEXT_PAIRED_MESSAGE) {
            extensionHere.value = true;
        }
    };
    window.addEventListener(`message`, listener);
    window.postMessage({ type: WEBEXT_PAIR_MESSAGE, code: code.value }, window.location.origin);
    // No answer within a moment means no extension here, the ordinary case when connecting a different browser.
    setTimeout(() => {
        extensionHere.value ??= false;
    }, 1200);
};

// Opening mints, then offers; closing forgets. A pairing left live in a closed tab is a credential nobody is watching.
// Drawn under a row, the panel opens as it mounts and goes when it unmounts, so both ends are watched for.
watch(
    () => props.visible,
    async (visible, was) => {
        if (!visible) {
            forgetOffer();
            if (was === true) {
                close();
            }
            return;
        }
        // The roster the pairing is confirmed against is read afresh, not taken from what was cached.
        void refresh();
        await connect(props.id);
        offer();
    },
    { immediate: true },
);

// The moment the extension reports in, tell the page so the capability's status refreshes behind the dialog.
watch(online, (isOnline) => {
    if (isOnline) {
        emit(`connected`);
    }
});

onBeforeUnmount(() => {
    forgetOffer();
    if (props.visible) {
        close();
    }
});
</script>

<template>
    <PairingFrame
        :open="visible"
        :inline="inline"
        :header="t(`capabilities.words.connect`, { id })"
        :description="pairsHere ? undefined : t(`capabilities.webExtConnectDialog.installIntenticExtensionIn`)"
        @update:open="emit(`update:visible`, $event)"
    >
        <div class="flex flex-col gap-4">
            <!-- Said beside whatever the pairing shows, not as a link in its chain: placed inside it, it cut the chain in two, and
                 "preparing" showed under a refusal and the command under "connected". -->
            <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
            <Notice v-if="online" tone="success">
                <b>{{ id }}</b> {{ t(`capabilities.webExtConnectDialog.connectedAllowOnSite`) }}
            </Notice>

            <Notice v-else-if="error" tone="danger">{{ error }}</Notice>

            <div v-else-if="minting || code === ``" class="text-muted">
                {{ t(`capabilities.words.preparingOneTimeConnection`) }}
            </div>

            <template v-else>
                <div v-if="pairsHere" class="flex flex-wrap items-center gap-2">
                    <Button tier="accent" size="small" :label="t(`capabilities.webExtConnectDialog.intenticBrowser`)" @click="pairHere">
                        <template #icon><Icon name="browsers" /></template>
                    </Button>
                    <span v-if="sentHere === code" class="text-xs text-subtle">{{ t(`capabilities.webExtConnectDialog.sayYesThere`) }}</span>
                </div>
                <!-- Extension in this browser already has the code: nothing to copy, so say so instead of risking a second paste. -->
                <Notice v-if="extensionHere === true" tone="info">
                    {{ t(`capabilities.webExtConnectDialog.extensionCodeOpenToolbar`) }} <b>!</b>{{ t(`capabilities.webExtConnectDialog.press`) }}
                    <b>{{ t(`ui.action.connect`) }}</b
                    >.
                </Notice>
                <template v-else>
                    <a v-if="install !== ``" :href="install" target="_blank" rel="noreferrer" class="underline">{{
                        t(`capabilities.webExtConnectDialog.installExtension`)
                    }}</a>
                    <Code :code="code" :wrap="true" />
                    <p class="text-2xs text-subtle">
                        {{ t(`capabilities.webExtConnectDialog.pasteIntoExtensionsPopup`) }}
                    </p>
                </template>
            </template>

            <!-- What connecting grants, as the dialog's closing footnote: on its own ground, not boxed as a second card. -->
            <p class="text-2xs text-muted">
                {{ t(`capabilities.words.onceConnectedAgentMay`) }} <b>{{ permissions }}</b
                >{{ t(`capabilities.webExtConnectDialog.onlyOnSitesAllow`) }}
            </p>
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
