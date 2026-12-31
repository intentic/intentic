<!-- Everything that arrived in this sandbox, newest first, wherever it is now; and the filing that puts it there. -->
<script setup lang="ts">
import type { FilingRule, NewFolder } from "@intentic/sandbox-contract/schemas/filing";
import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { errorMessage } from "@intentic/base/errors";
import { Await, Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { SHARED_SCOPE } from "../../../app/workspaceScope";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useTier } from "../../../client/sandbox/useTier";
import { saveAddress, saveBlob } from "../../../lib/files/saveBlob";
import { here, page } from "../../../lib/routes/links";
import { useDownloads } from "../../../models/downloads/useDownloads";
import { DOWNLOADS, taughtLine, useFiling } from "../../../models/downloads/useFiling";
import { askInstall, canInstall } from "../../../models/install/installAsk";
import { isDownloadedInstaller } from "../../../models/install/installers";
import { useMessagesApi } from "../../../models/contacts/messagesApi";
import { askSendTo } from "../../../models/send-to/sendToAsk";
import { workspaceSend } from "../../../models/send-to/workspaceFiles";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { deletedReceipt } from "../explorer/entryNames";
import { useDeleteUndo } from "../explorer/undo/useDeleteUndo";
import { downloadEntries } from "../files/downloadEntries";
import DownloadRow from "./DownloadRow.vue";
import FilingOffer from "./FilingOffer.vue";
import FolderMenu from "./FolderMenu.vue";
import NewFolders from "./NewFolders.vue";

const emit = defineEmits<{
    /** Something was opened elsewhere, so what holds the list can close. */
    done: [];
    /** Opens "Send to…" on a file, hung off what is handed to it, once what holds the list has closed. */
    send: [open: (from?: HTMLElement) => void];
    /** Opens what filing goes by, once what holds the list has closed. */
    filing: [];
}>();

const t = useT();
const router = useRouter();
const { canWrite, canShip } = useTier();
const { files, loaded } = useDownloads();
const { filing, getting, modelFailure, tryIt, turn, dismiss, forget, restore, file: fileTo, fileSuggested, suggestFolders, makeFolder } = useFiling();
const messages = useMessagesApi();
const store = useWorkspaceTree();
const { sayDeleted } = useDeleteUndo();

const failed = ref<string>();
const act = async (work: () => Promise<unknown>): Promise<void> => {
    failed.value = undefined;
    try {
        await work();
    } catch (error) {
        failed.value = errorMessage(error);
    }
};

const goTo = (address: string): void => {
    emit(`done`);
    void router.push(address);
};
// A contact's file is read where it was sent, beside what was said with it.
const open = ({ path, from }: DownloadedFile): void => {
    if (path !== undefined) {
        goTo(here(page.workspace(path)));
    } else if (from?.kind === `contact`) {
        goTo(here(page.contacts(from.contact)));
    }
};
// The sheet stands over the page, and the list under it gives way.
const installs = ({ state, name, path, onPc }: DownloadedFile): boolean =>
    canInstall.value && state === `here` && (path !== undefined || onPc === true) && isDownloadedInstaller(name);
const install = ({ id, name, path = id }: DownloadedFile): void => {
    emit(`done`);
    askInstall({ path, name });
};
const send = ({ name, path, message, size }: DownloadedFile): void => {
    if (path !== undefined) {
        const sends = workspaceSend([{ path, type: `file`, size }], SHARED_SCOPE);
        if (sends !== undefined) {
            emit(`send`, sends.run);
        }
    } else if (message !== undefined) {
        emit(`send`, (anchor) => askSendTo([{ source: { kind: `message`, message, name }, name, size }], { anchor }));
    }
};
const save = ({ name, path, message }: DownloadedFile): Promise<void> =>
    act(async () => {
        if (path !== undefined) {
            await downloadEntries([{ path, type: `file` }], SHARED_SCOPE);
        } else if (message !== undefined) {
            const address = await messages.savedFrom?.(message, name);
            if (address === undefined) {
                saveBlob(await messages.file(message, name), name);
            } else {
                saveAddress(address, name);
            }
        }
    });
const stop = ({ id }: DownloadedFile): Promise<void> => act(() => sandboxRpc.downloads.stop({ id }));

/* FILING: offered once enough has piled up to see what it would do; after that a file's folder is pressed on its own row. */

const OFFERED_FROM = 5;
const loose = computed(() => files.value.filter(({ path, onPc, folder }) => (path !== undefined || onPc === true) && folder === undefined));
const isOffered = computed(
    () => canShip.value && filing.value !== undefined && !filing.value.on && !filing.value.dismissed && (loose.value.length >= OFFERED_FROM || filing.value.trial !== undefined),
);
// One file alone is moved on its own row.
const sure = computed(() => (filing.value?.on === true ? loose.value.filter((file) => file.sure === true).length : 0));
const moves = computed(() => canWrite.value && filing.value !== undefined);
const isGetting = computed(() => filing.value?.on === true && getting.value !== undefined);

const menu = ref<{ readonly file: DownloadedFile; readonly from: HTMLElement }>();
const menuOpen = computed({ get: () => menu.value !== undefined, set: (on) => (menu.value = on ? menu.value : undefined) });
// The menu has closed by the time it says what was picked, and with it whose file it was.
const asked = ref<DownloadedFile>();
const ask = (file: DownloadedFile, from: HTMLElement): void => {
    asked.value = file;
    menu.value = { file, from };
};
const placed = (folder: string): Promise<void> => (asked.value === undefined ? Promise.resolve() : move(asked.value, folder));
const taught = ref<{ readonly path: string; readonly rule: FilingRule }>();
// One on the PC has no path yet, and goes by its id.
const move = ({ id, path = id }: DownloadedFile, folder: string): Promise<void> =>
    act(async () => {
        const moved = await fileTo(path, folder);
        taught.value = filing.value?.on === true && moved.rule !== undefined ? { path: moved.path, rule: moved.rule } : undefined;
    });
const unlearn = (): Promise<void> =>
    act(async () => {
        if (taught.value !== undefined) {
            await forget(taught.value.rule);
            taught.value = undefined;
        }
    });

// Folders for what belongs in none: worth asking for once there are a few such files, and only of a model that writes.
const HOMELESS_FROM = 3;
const canSuggest = computed(
    () => canShip.value && filing.value?.on === true && filing.value.writes && loose.value.filter(({ suggested }) => suggested === undefined).length >= HOMELESS_FROM,
);
const proposed = ref<readonly NewFolder[]>();
const isProposing = ref(false);
const propose = async (): Promise<void> => {
    isProposing.value = true;
    await act(async () => {
        proposed.value = await suggestFolders();
    });
    isProposing.value = false;
};
// Off the list as it is pressed, so it is made once; back on it where it could not be.
const make = (folder: NewFolder): Promise<void> =>
    act(async () => {
        const left = (proposed.value ?? []).filter((one) => one !== folder);
        proposed.value = left.length === 0 ? undefined : left;
        try {
            await makeFolder(folder);
        } catch (error) {
            proposed.value = [folder, ...(proposed.value ?? [])];
            throw error;
        }
    });

const remove = ({ path }: DownloadedFile): Promise<void> =>
    act(async () => {
        if (path !== undefined) {
            sayDeleted(deletedReceipt([path]), await store.removeEntries([path]));
        }
    });
</script>

<template>
    <div class="flex min-h-0 flex-col gap-1" data-downloads>
        <Await :of="loaded">
            <FilingOffer
                v-if="isOffered && filing"
                :filing="filing"
                :getting="getting"
                :try-it="(own) => act(() => tryIt(own))"
                :turn-on="() => act(() => turn(true))"
                @dismiss="act(dismiss)"
                @folders="emit(`filing`)"
            />
            <p v-else-if="isGetting" class="flex items-baseline justify-between gap-3 px-1.5 py-1 text-2xs text-muted">
                <span class="truncate">{{ t(`downloads.filing.getting`, { label: filing?.model.label ?? `` }) }}</span>
                <span class="shrink-0 tabular-nums">{{ getting }}</span>
            </p>
            <Button
                v-else-if="sure > 1"
                tier="accent"
                size="small"
                class="mx-1.5 my-1 self-start"
                :label="t(`downloads.filing.moveSure`, { count: sure }, sure)"
                @click="act(fileSuggested)"
            />
            <NewFolders v-if="proposed" v-model="proposed" @make="make" />
            <p v-if="files.length === 0" class="px-1.5 py-1 text-xs text-muted">{{ t(`downloads.none`) }}</p>
            <ul v-else class="flex max-h-96 flex-col overflow-y-auto pointer-coarse:max-h-none">
                <DownloadRow
                    v-for="file in files"
                    :key="file.id"
                    :file="file"
                    :removes="canWrite"
                    :moves="moves"
                    :installs="installs(file)"
                    :taught="taught !== undefined && taught.path === file.path ? taughtLine(taught.rule) : undefined"
                    @open="open(file)"
                    @install="install(file)"
                    @send="send(file)"
                    @save="save(file)"
                    @stop="stop(file)"
                    @remove="remove(file)"
                    @restore="act(() => restore($event))"
                    @move="move(file, $event)"
                    @place="ask(file, $event)"
                    @forget="unlearn"
                />
            </ul>
        </Await>
        <p v-if="failed ?? modelFailure" class="px-1.5 text-2xs text-danger" role="alert">{{ failed ?? modelFailure }}</p>
        <div class="flex flex-wrap items-center">
            <Button v-if="loose.some(({ onPc }) => onPc !== true)" tier="quiet" size="small" :label="t(`downloads.folder`)" @click="goTo(here(page.workspace(`downloads`)))">
                <template #icon><Icon name="folder-open" /></template>
            </Button>
            <Button v-if="canSuggest" tier="quiet" size="small" :label="t(`downloads.filing.newFolders`)" :loading="isProposing" @click="propose">
                <template #icon><Icon name="sparkles" /></template>
            </Button>
            <Button v-if="canShip && filing" tier="quiet" size="small" class="ml-auto" :label="t(`downloads.filing.settings`)" @click="emit(`filing`)">
                <template #icon><Icon name="cog" /></template>
            </Button>
        </div>
        <FolderMenu
            v-model:open="menuOpen"
            :anchor="menu?.from"
            :folders="filing?.folders ?? []"
            :now="menu?.file.folder ?? DOWNLOADS"
            :suggested="menu?.file.suggested"
            @pick="placed"
        />
    </div>
</template>
