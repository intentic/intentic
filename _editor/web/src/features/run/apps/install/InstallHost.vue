<!-- THE ONE INSTALL SHEET, and what follows an install once it is put away (2026-12-31): held by the shell while a file is asked
     about or an install of this window's goes on. An installer with a window of its own takes the sheet's place, as it would on
     anybody's computer; one that ends with the sheet away says so on a receipt, with the app and the way to be rid of its
     installer. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { errorMessage } from "@intentic/base/errors";
import { useT } from "@intentic/ui/i18n";
import { installAsk, askInstall, closeInstall } from "../../../../models/install/installAsk";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { useAppPresses, useNativeApps } from "../useNativeApps";
import { endOf, forgetInstall, hasWizard, hearInstalls, type Installing, markShown, takeUpInstall } from "./installing";
import InstallSheet from "./InstallSheet.vue";
import { canDeleteInstaller, useInstallerDelete } from "./installerFile";

const t = useT();
const router = useRouter();
const presses = useAppPresses(router);
const { state } = useNativeApps(ref(true));
const { queue, report, say } = useNotifications();
const deleteInstaller = useInstallerDelete();

const isShown = ({ path }: Installing): boolean => installAsk.value?.path === path;

const clearAway = async (path: string): Promise<void> => {
    try {
        await deleteInstaller(path);
        say(t(`run.install.deleted`));
    } catch (error) {
        report({ tone: `problem`, title: t(`workspace.fileVerbs.couldntDelete`), detail: errorMessage(error) });
    }
};
const receipt = (one: Installing): void => {
    const { path, name, app, landed } = one;
    forgetInstall(path);
    if (endOf(one) === `failed`) {
        const again = { label: t(`run.install.seeWhy`), run: () => askInstall({ path, name }) };
        queue({ tone: `problem`, title: t(`run.apps.couldntInstall`, { name: app }), ...(one.job?.error === undefined ? {} : { detail: one.job.error }), actions: [again] });
        return;
    }
    queue({
        tone: `done`,
        title: t(`run.install.done`, { name: app }),
        actions: [
            ...(landed === undefined ? [] : [{ label: t(`ui.action.open`), run: () => presses.open(landed) }]),
            ...(canDeleteInstaller(path) ? [{ label: t(`run.install.deleteInstaller`), tier: `quiet` as const, run: () => clearAway(path) }] : []),
        ],
    });
};

const moved = (now: Installing, was: Installing): void => {
    if (hasWizard(now) && now.shown !== true && now.job !== undefined) {
        markShown(now.path);
        presses.answer(now.job);
        if (isShown(now)) {
            closeInstall();
        }
        return;
    }
    // Told once, as it ends; the sheet says it itself while it is up.
    if (endOf(now) !== undefined && endOf(was) === undefined && !isShown(now)) {
        receipt(now);
    }
};

watch(
    [state, installAsk],
    ([now, ask]) => {
        if (now !== undefined) {
            if (ask !== undefined) {
                takeUpInstall(ask, now);
            }
            hearInstalls(now, moved);
        }
    },
    { immediate: true },
);

const key = computed(() => installAsk.value?.path);
</script>

<template>
    <InstallSheet v-if="installAsk" :key="key" :ask="installAsk" :state="state" :presses="presses" />
</template>
