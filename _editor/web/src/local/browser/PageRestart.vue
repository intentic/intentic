<!-- A PROTECTED VIDEO on the page in front plays once the browser was started again, in a row between the address bar and the
     page. Only ever in the first run on a computer, which fetched what plays it. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { LocalBrowserHost } from "../../app/environments/localHost";

const { host } = defineProps<{ host: Pick<LocalBrowserHost, `restart`> }>();

const t = useT();
const answering = ref(false);
const failed = ref<string>();
const answer = async (now: boolean): Promise<void> => {
    answering.value = true;
    failed.value = undefined;
    try {
        await host.restart(now);
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        answering.value = false;
    }
};
</script>

<template>
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs" role="status">
        <span class="text-content">{{ t(`local.browser.restart.plays`) }}</span>
        <span v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</span>
        <span class="ml-auto flex items-center gap-1.5">
            <Button size="small" tier="quiet" :disabled="answering" :label="t(`local.browser.restart.later`)" @click="answer(false)" />
            <Button size="small" tier="accent" :disabled="answering" :label="t(`local.browser.restart.now`)" @click="answer(true)" />
        </span>
    </div>
</template>
