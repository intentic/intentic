<!-- A TAB'S PAGE, OPENED IN A SANDBOX'S OWN BROWSER (the app's browser/send.rs). Its address goes; the reader's sign-in for
     the site goes only where they say so here, which is asked each time and never remembered. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Modal, Notice, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { LocalBrowserHost, LocalBrowserOtherAccount, LocalBrowserSandbox } from "../../../app/environments/localHost";
import { shownAddress, shownSite, siteOf } from "./agentSites";

const { host, sandbox, tab } = defineProps<{
    host: LocalBrowserHost;
    sandbox: LocalBrowserSandbox;
    tab: { readonly id: number; readonly url: string; readonly account?: LocalBrowserOtherAccount | undefined };
}>();
const emit = defineEmits<{ done: [] }>();

const t = useT();
// None for a page of Intentic's own, whose sign-in is never one to send.
const site = computed(() => siteOf(tab.url, [sandbox], tab.account));
const named = computed(() => ({ name: sandbox.name, site: shownSite(site.value ?? ``) }));
const signIn = ref(false);

const sending = ref(false);
const failed = ref<string>();
const send = async (): Promise<void> => {
    sending.value = true;
    failed.value = undefined;
    try {
        await host.sendTab(tab.id, sandbox.url, signIn.value);
        emit(`done`);
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        sending.value = false;
    }
};
</script>

<template>
    <Modal :open="true" size="sm" :header="t(`local.browser.send.openIn`, named)" @update:open="emit(`done`)">
        <div class="flex flex-col gap-3">
            <p class="line-clamp-2 text-xs text-muted wrap-anywhere" :title="tab.url">{{ shownAddress(tab.url) }}</p>
            <label v-if="site !== undefined" class="flex cursor-pointer items-center justify-between gap-3 text-sm text-content">
                {{ t(`local.browser.send.signIn`, named) }}
                <ToggleSwitch v-model="signIn" :disabled="sending" />
            </label>
            <Notice v-if="signIn" tone="warning">{{ t(`local.browser.send.means`, named) }}</Notice>
            <Notice v-if="failed" tone="danger">{{ failed }}</Notice>
        </div>
        <template #footer>
            <Button tier="quiet" :label="t(`ui.action.cancel`)" @click="emit(`done`)" />
            <Button tier="accent" :label="t(`ui.action.open`)" :loading="sending" @click="send" />
        </template>
    </Modal>
</template>
