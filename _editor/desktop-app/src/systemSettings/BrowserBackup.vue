<script setup lang="ts">
import { Button, formatDateTime, freshness, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import {
    backUpBrowser,
    type BrowserBackup,
    browserBackups,
    browserDoing,
    browserFailed,
    browserKept,
    browserMade,
    findBrowserBackups,
    removeBrowserData,
    restoreBrowser,
    showBackupKey,
    undoBrowserRestore,
} from "../device/intenticOs/browserBackup";

// THE BROWSER'S BACKUP (device/intenticOs/browserBackup.ts): when the last one was made, and under the row, once asked, where
// the next goes or which one comes back. A backup that came back leaves what was there before, for a week.

const t = useT();

const open = ref<`backUp` | `restore`>();
const busy = computed(() => browserDoing.value !== undefined);

const standing = computed(() => {
    if (browserDoing.value === `backUp` || browserDoing.value === `restore`) {
        return t(`desktop.os.browser.doing.${browserDoing.value}`);
    }
    const kept = browserKept.value;
    if (kept === undefined || kept.at === null) {
        return t(`desktop.os.browser.never`);
    }
    const when = freshness(kept.at);
    return kept.drive === null ? t(`desktop.os.browser.inDownloads`, { when }) : t(`desktop.os.browser.onDrive`, { when, drive: kept.drive });
});

const backUp = (drive?: string): void => {
    open.value = undefined;
    void backUpBrowser(drive);
};
/** With no drive in there is one place it can go. */
const pickPlace = (): void => {
    if (browserKept.value?.drives.length === 0) {
        backUp();
    } else {
        open.value = open.value === `backUp` ? undefined : `backUp`;
    }
};
const pickBackup = (): void => {
    open.value = open.value === `restore` ? undefined : `restore`;
    if (open.value === `restore`) {
        void findBrowserBackups();
    }
};
const restore = async (backup: BrowserBackup): Promise<void> => {
    await restoreBrowser(backup);
    open.value = undefined;
};
</script>

<template>
    <RowGroup v-if="browserKept" :aria-busy="busy">
        <Row :icon="busy ? `spinner` : `globe`" :spin="busy" :title="t(`desktop.os.browser.title`)" :description="standing">
            <template #control>
                <Button
                    size="small"
                    tier="quiet"
                    :disabled="busy"
                    :aria-expanded="open === `restore`"
                    :label="t(`desktop.os.browser.restore`)"
                    @click="pickBackup"
                />
                <Button
                    size="small"
                    tier="boring"
                    :disabled="busy"
                    :aria-expanded="open === `backUp`"
                    :label="t(`desktop.os.browser.backUp`)"
                    @click="pickPlace"
                />
            </template>
            <template v-if="open !== undefined && !busy" #below>
                <RowNote v-if="open === `restore` && browserBackups === undefined">{{ t(`desktop.os.browser.looking`) }}</RowNote>
                <RowNote v-else-if="open === `restore` && browserBackups?.length === 0">{{ t(`desktop.os.browser.none`) }}</RowNote>
                <RowGroup v-else density="dense">
                    <template v-if="open === `backUp`">
                        <Row as="button" icon="download" interactive chevron :title="t(`desktop.os.browser.downloads`)" @click="backUp()" />
                        <Row
                            v-for="drive in browserKept.drives"
                            :key="drive.device"
                            as="button"
                            icon="save"
                            interactive
                            chevron
                            :title="drive.name"
                            @click="backUp(drive.device)"
                        />
                    </template>
                    <template v-else>
                        <Row
                            v-for="backup in browserBackups"
                            :key="backup.path"
                            as="button"
                            icon="archive"
                            interactive
                            chevron
                            :title="formatDateTime(backup.at)"
                            :description="[backup.from || t(`desktop.os.browser.aPc`), backup.drive ?? t(`desktop.os.browser.downloads`)].join(` · `)"
                            @click="() => void restore(backup)"
                        />
                    </template>
                </RowGroup>
            </template>
        </Row>
        <RowNote v-if="browserFailed" icon="exclamation-circle" tone="warning">
            {{ t(`desktop.os.browser.failed.${browserFailed.verb}`) }}
            <template v-if="browserFailed.why">{{ t(`desktop.os.browser.why.${browserFailed.why}`) }}</template>
        </RowNote>
        <RowNote v-else-if="browserMade && !busy && open === undefined" icon="key">{{ t(`desktop.os.browser.opensWith`) }}</RowNote>

        <Row v-if="browserKept.before" icon="undo" :title="t(`desktop.os.browser.before`)">
            <template #control>
                <Button size="small" tier="boring" :disabled="busy" :label="t(`desktop.os.browser.undo`)" @click="() => void undoBrowserRestore()" />
            </template>
        </Row>
        <Row v-if="browserKept.key" icon="key" :title="t(`desktop.os.recovery.key`)">
            <template #control>
                <Button size="small" tier="boring" :label="t(`desktop.os.recovery.show`)" @click="() => void showBackupKey()" />
            </template>
        </Row>
        <Row icon="trash" :title="t(`desktop.os.browser.data`)">
            <template #control>
                <Button size="small" tier="boring" :disabled="busy" :label="t(`desktop.os.browser.remove`)" @click="() => void removeBrowserData()" />
            </template>
        </Row>
    </RowGroup>
</template>
