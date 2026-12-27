<!-- THE SANDBOX THIS PC CAME WITH, on a new tab, for as long as it has no apps to show there: how far it is while it is being
     made, why that stopped with the press that goes on, and once it is there the two ways to an app in it: from the sandbox
     the person uses, or a new one. -->
<script setup lang="ts">
import { Button, Meter, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import { copyPath, getAppsPath, sandboxPath } from "../sandboxPaths";

const { box, like, others } = defineProps<{
    box: LocalBrowserListed;
    /** The sandbox it is most likely wanted like; none where that is a guess. */
    like: LocalBrowserListed | undefined;
    /** Whether the person has another at all. */
    others: boolean;
}>();
const emit = defineEmits<{ go: [path: string] }>();

const t = useT();
</script>

<template>
    <section class="flex max-w-full flex-col items-center gap-2.5 text-center" :aria-label="t(`local.browser.newTab.onThisPc`)" data-this-pc>
        <template v-if="box.making === undefined">
            <span class="flex items-center gap-1.5 text-xs text-muted" aria-hidden="true">
                <SandboxLogo :image="box.image ?? null" :name="box.name" :size="16" class="shrink-0" />
                {{ t(`local.browser.newTab.onThisPc`) }}
            </span>
            <span class="flex flex-wrap items-center justify-center gap-2">
                <Button
                    v-if="others"
                    size="small"
                    tier="boring"
                    :label="like ? t(`local.browser.newTab.copyFrom`, { name: like.name }) : t(`sandbox.copy.title`)"
                    @click="emit(`go`, copyPath(box.id, { from: like?.id }))"
                >
                    <template v-if="like" #icon><SandboxLogo :image="like.image ?? null" :name="like.name" :size="16" /></template>
                </Button>
                <Button size="small" tier="boring" :label="t(`local.browser.newTab.getApp`)" @click="emit(`go`, getAppsPath(box.id))" />
            </span>
        </template>
        <template v-else-if="box.making.failed === undefined">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.newTab.making`) }}</p>
            <Meter size="md" class="w-56 max-w-full" :value="box.making.share" :label="t(`local.browser.newTab.making`)" />
        </template>
        <template v-else>
            <p class="text-sm font-medium text-content">{{ t(`local.browser.newTab.makingFailed`) }}</p>
            <p class="max-w-md text-xs text-muted">{{ box.making.failed }}</p>
            <Button size="small" tier="boring" :label="t(`ui.action.tryAgain`)" @click="emit(`go`, sandboxPath(box.id))" />
        </template>
    </section>
</template>
