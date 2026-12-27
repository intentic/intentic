<!-- WHAT A PAGE ASKS TO USE OF THIS COMPUTER, in a row between the address bar and the page: nothing of this page's can lie
     over a web page without stilling it, and a call that asks for the camera is best left running. The screen is asked for each
     time, so a yes to it is for this once. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import type { LocalBrowserAsking, LocalBrowserHost } from "../../app/environments/localHost";
import { PERMISSION_ICONS, permissionDoes, siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, asking } = defineProps<{ host: Pick<LocalBrowserHost, `answer`>; asking: LocalBrowserAsking }>();

const t = useT();
const isScreen = computed(() => asking.permissions.includes(`screen`));
const answering = ref(false);
const failed = ref<string>();
watch(
    () => asking.id,
    () => (failed.value = undefined),
);
const answer = async (reply: `allow` | `once` | `block`): Promise<void> => {
    answering.value = true;
    failed.value = undefined;
    try {
        await host.answer(asking.id, reply);
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        answering.value = false;
    }
};
</script>

<template>
    <div
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs"
        role="alertdialog"
        :aria-label="siteName(asking.site)"
    >
        <span class="text-content">{{ t(`browsers.tools.siteWants`, { site: siteName(asking.site) ?? `` }) }}</span>
        <span v-for="permission in asking.permissions" :key="permission" class="flex items-center gap-1.5 text-content">
            <Icon :name="permission === `screen` ? `screen` : PERMISSION_ICONS[permission]" class="shrink-0 text-2xs text-muted" />
            {{ permission === `screen` ? t(`local.browser.seeScreen`) : permissionDoes(permission) }}
        </span>
        <span v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</span>
        <span class="ml-auto flex items-center gap-1.5">
            <Button size="small" tier="quiet" :disabled="answering" :label="t(`browsers.tools.block`)" @click="answer(`block`)" />
            <Button v-if="!isScreen" size="small" tier="quiet" :disabled="answering" :label="t(`local.browser.allowOnce`)" @click="answer(`once`)" />
            <Button size="small" tier="accent" :disabled="answering" :label="t(`browsers.tools.allow`)" @click="answer(isScreen ? `once` : `allow`)" />
        </span>
    </div>
</template>
