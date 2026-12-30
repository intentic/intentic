<!-- A Chromium browser's saved passwords brought in through its own export: one button per browser profile; pressed, the browser opens, its export page's address is on the clipboard with the one thing to click there, and the CSV it saves into Downloads is taken in, then deleted, which is said. -->
<script setup lang="ts">
import { AddressField, Button, clipboardOf, Icon, Notice, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../../i18n.js";
import { useComfort } from "../comfort.js";
import type { PasswordsPort, PasswordStore } from "../port.js";
import { cancelBringIn, runOf, startBringIn } from "./bringInRun.js";
import { allHere, bringInLabel, storeName } from "./stores.js";

const { port, stores } = defineProps<{ port: Pick<PasswordsPort, `bringIn`>; stores: readonly PasswordStore[] }>();

const comfort = useComfort();
const chromium = computed(() => stores.filter((store) => store.kind === `chromium` && store.exportPage !== undefined && store.logins !== 0));
// The run lives as long as the app (bringInRun.ts), so a view opened again finds it where it was.
const stage = computed(() => runOf(port.bringIn));
const busy = computed(() => stage.value?.kind === `waiting` || stage.value?.kind === `importing`);

/** The last folder of a path: `Downloads` of C:\Users\ada\Downloads. */
const folderName = (path: string | undefined): string => path?.split(/[\\/]/u).findLast((part) => part !== ``) ?? t(`app.bringIn.downloads`);

// Never throws: outside a secure context there is no clipboard at all, and a browser may refuse the write.
const copyAddress = async (page: string, from: Element | undefined): Promise<boolean> => {
    try {
        await clipboardOf(from).writeText(page);
        return true;
    } catch {
        // refused or unavailable is the `false` this answers; the address is on screen to copy.
        return false;
    }
};

const start = async (store: PasswordStore, event: Event): Promise<void> => {
    const bringIn = port.bringIn;
    const page = store.exportPage;
    if (bringIn === undefined || page === undefined || busy.value) {
        return;
    }
    // Written while the press still counts as the person's own gesture; a refusal leaves the address on screen to copy.
    const copied = await copyAddress(page, event.currentTarget instanceof Element ? event.currentTarget : undefined);
    void startBringIn(bringIn, store, copied);
};

const fileName = (path: string): string => path.split(/[\\/]/u).pop() ?? path;
const active = (store: PasswordStore): boolean => stage.value?.store.id === store.id;
</script>

<template>
    <div v-if="chromium.length > 0" class="flex flex-col gap-2" data-testid="browser-stores">
        <template v-for="(store, at) in chromium" :key="store.id">
            <!-- The one under way, or what came of it, in the place of its button. -->
            <div v-if="active(store) && stage" class="flex flex-col gap-3 rounded-lg bg-overlay px-3 py-3 text-xs" data-testid="bring-in">
                <template v-if="stage.kind === `waiting`">
                    <ol class="flex list-decimal flex-col gap-2 pl-4 text-content">
                        <li>
                            <span>{{ stage.opened?.opened === false ? t(`app.bringIn.open`, { browser: store.browser }) : stage.copied ? t(`app.bringIn.paste`, { browser: store.browser }) : t(`app.bringIn.pasteThis`, { browser: store.browser }) }}</span>
                            <AddressField class="mt-1.5" :value="store.exportPage ?? ``" />
                        </li>
                        <li>{{ store.exportSteps === `menu` ? t(`app.bringIn.clickMenu`) : t(`app.bringIn.clickDownload`) }}</li>
                    </ol>
                    <div class="flex flex-wrap items-center gap-3">
                        <p class="flex min-w-0 flex-1 items-baseline gap-1.5 text-info" role="status"><Icon name="spinner" spin />{{ t(`app.bringIn.waiting`, { folder: folderName(stage.opened?.folders[0]) }) }}</p>
                        <button type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click="cancelBringIn()">{{ t(`app.cancel`) }}</button>
                    </div>
                </template>
                <p v-else-if="stage.kind === `importing`" class="flex items-baseline gap-1.5 text-info" role="status">
                    <Icon name="spinner" spin />{{ t(comfort ? `app.bringIn.importingNow` : `app.bringIn.importing`, { file: fileName(stage.file) }) }}
                </p>
                <template v-else-if="stage.kind === `done`">
                    <p v-if="stage.brought.result" class="flex items-baseline gap-1.5 text-success" role="status"><Icon name="check" />{{ t(`app.import.result`, { ...stage.brought.result }) }}</p>
                    <Notice v-else tone="danger" size="sm">{{ t(`app.bringIn.refused`, { why: stage.brought.refused ?? `` }) }}</Notice>
                    <p v-if="stage.brought.deleted" class="flex items-baseline gap-1.5 text-muted"><Icon name="trash" />{{ t(`app.bringIn.deleted`, { file: stage.brought.file }) }}</p>
                    <Notice v-else tone="danger" size="sm" data-testid="delete-failed">{{ t(`app.bringIn.deleteFailed`, { file: stage.brought.file, why: stage.brought.deleteFailed ?? `` }) }}</Notice>
                </template>
                <Notice v-else-if="stage.kind === `timeout`" tone="warning" size="sm">{{ t(`app.bringIn.timeout`, { folder: folderName(stage.folders[0]), browser: store.browser }) }}</Notice>
                <Notice v-else tone="danger" size="sm">{{ stage.message }}</Notice>
                <Button v-if="!busy" class="self-start" tier="boring" size="small" :label="t(`app.bringIn.again`)" @click="start(store, $event)" />
            </div>
            <div v-else-if="allHere(store)" class="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
                <span class="flex items-baseline gap-1.5 text-muted"><Icon name="check" />{{ t(`app.bringIn.allHere`, { count: store.logins ?? 0, browser: storeName(store, stores) }, store.logins ?? 0) }}</span>
                <button type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" :disabled="busy" @click="start(store, $event)">{{ t(`app.bringIn.again`) }}</button>
            </div>
            <Button v-else class="self-start" :tier="at === 0 ? `accent` : `boring`" :label="bringInLabel(store, stores)" :disabled="busy" @click="start(store, $event)">
                <template #icon><Icon name="download" /></template>
            </Button>
        </template>
    </div>
</template>
