<!-- A PROCESS'S PAGE IN A LOCAL WINDOW (`/process/<id>`, models/processes/processAddress.ts): the same page Home draws in
     the chat's place, answered here, in this window. What it made opens on the reader's press: a sandbox opens in the
     workspace, in this window's place, which is the one press that goes there. Devices keeps its fuller card for the
     app's own runs on this computer, one press away. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { localHost } from "../../app/environments/localHost";
import type { ProcessAction, ProcessReport } from "../../app/environments/processes/processReport";
import { useFaceProcesses } from "../../models/processes/faceProcesses";
import ProcessPage from "../../parts/processes/ProcessPage.vue";

// The process the route names (`props: true`, router/index.ts).
const { id } = defineProps<{ id: string }>();
const t = useT();
const router = useRouter();
const host = localHost();
const processes = useFaceProcesses();
const report = computed(() => processes.list.value.find((entry) => entry.id === id));
// The runs whose fuller card is Devices' (the app's own work on this computer).
const DEVICE_KINDS = new Set([`sandbox-setup`, `pc-setup`, `docker`, `recreate`, `fix`, `sync`, `engine-move`]);
const devices = computed(() => host.views.find((view) => view.section === `devices`));
const onDevices = computed(() => report.value !== undefined && report.value.origin === `app` && DEVICE_KINDS.has(report.value.kind) && devices.value !== undefined);

// `on`: the report the page drew, which outlives the app's list once a finished run is put away (ProcessPage.vue).
const answer = (act: ProcessAction, need?: string, on?: ProcessReport): void => {
    const current = report.value ?? on;
    if (current === undefined) {
        // A page whose run is gone has only its way back.
        if (act === `dismiss`) {
            void router.replace(localPath(`files`));
        }
        return;
    }
    // The sandbox it made, opened where sandboxes are: the reader's own press, so the window takes the workspace.
    if (act === `open` && current.sandboxId !== undefined) {
        processes.act(current, `dismiss`);
        void host.openWorkspace(`/?sandbox=${encodeURIComponent(current.sandboxId)}`);
        // On Intentic OS the sandbox is a tab beside this one, which has nothing more to say.
        if (host.tab !== undefined) {
            void router.replace(localPath(`files`));
        }
        return;
    }
    processes.act(current, act, need);
    if (act === `dismiss` || act === `cancel`) {
        void router.replace(localPath(`files`));
    }
};
</script>

<template>
    <ProcessPage :id="id" :report="report" data-local-process @act="answer">
        <RouterLink v-if="onDevices && devices" :to="`/${devices.path}`" :class="ui.textButton({ flush: true })">{{
            t(`processes.page.devices`)
        }}</RouterLink>
    </ProcessPage>
</template>
