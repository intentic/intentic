<!-- Everything that arrived in this sandbox, newest first, and the folder it is in. -->
<script setup lang="ts">
import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { errorMessage } from "@intentic/base/errors";
import { Await, Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { useRouter } from "vue-router";
import { SHARED_SCOPE } from "../../../app/workspaceScope";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useTier } from "../../../client/sandbox/useTier";
import { saveAddress, saveBlob } from "../../../lib/files/saveBlob";
import { here, page } from "../../../lib/routes/links";
import { useDownloads } from "../../../models/downloads/useDownloads";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { askSendTo } from "../../../models/send-to/sendToAsk";
import { workspaceSend } from "../../../models/send-to/workspaceFiles";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { deletedReceipt } from "../explorer/entryNames";
import { useDeleteUndo } from "../explorer/undo/useDeleteUndo";
import { downloadEntries } from "../files/downloadEntries";
import DownloadRow from "./DownloadRow.vue";

const emit = defineEmits<{
    /** Something was opened elsewhere, so what holds the list can close. */
    done: [];
    /** Opens "Send to…" on a file, hung off what is handed to it, once what holds the list has closed. */
    send: [open: (from?: HTMLElement) => void];
}>();

const t = useT();
const router = useRouter();
const { canWrite } = useTier();
const { files, loaded } = useDownloads();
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
        goTo(here(page.messages(from.contact)));
    }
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
            <p v-if="files.length === 0" class="px-1.5 py-1 text-xs text-muted">{{ t(`downloads.none`) }}</p>
            <ul v-else class="flex max-h-96 flex-col overflow-y-auto pointer-coarse:max-h-none">
                <DownloadRow
                    v-for="file in files"
                    :key="file.id"
                    :file="file"
                    :removes="canWrite"
                    @open="open(file)"
                    @send="send(file)"
                    @save="save(file)"
                    @stop="stop(file)"
                    @remove="remove(file)"
                />
            </ul>
        </Await>
        <p v-if="failed" class="px-1.5 text-2xs text-danger" role="alert">{{ failed }}</p>
        <Button
            v-if="files.some(({ path }) => path !== undefined)"
            tier="quiet"
            size="small"
            class="-ml-1.5 self-start"
            :label="t(`downloads.folder`)"
            @click="goTo(here(page.workspace(`downloads`)))"
        >
            <template #icon><Icon name="folder-open" /></template>
        </Button>
    </div>
</template>
