<!-- A PAGE THAT SEES THE SCREEN, said in a row between the address bar and the page for as long as it does, whichever tab is in
     front. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { LocalBrowserHost, LocalBrowserSharing } from "../../app/environments/localHost";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, sharing } = defineProps<{ host: Pick<LocalBrowserHost, `stopSharing`>; sharing: LocalBrowserSharing }>();

const t = useT();
const stopping = ref(false);
const failed = ref<string>();
const stop = async (): Promise<void> => {
    stopping.value = true;
    failed.value = undefined;
    try {
        await host.stopSharing(sharing.tab);
    } catch (error) {
        failed.value = errorMessage(error);
        stopping.value = false;
    }
};
</script>

<template>
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs" role="status">
        <span class="flex items-center gap-1.5 text-content">
            <Icon name="screen" class="shrink-0 text-2xs text-danger" />
            {{ t(`local.browser.seesScreen`, { site: siteName(sharing.site) ?? sharing.site }) }}
        </span>
        <span v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</span>
        <Button class="ml-auto" size="small" tier="accent" :disabled="stopping" :label="t(`browsers.tools.stop`)" @click="stop" />
    </div>
</template>
