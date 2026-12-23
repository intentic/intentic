import { sandboxRef } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { dismissOperation, operationAt, operationKey } from "../../../../workbench/operations/operations";

export const LOCAL_ADD = operationKey<{ model: string; label: string; chat: boolean }>()(() => `models/local/add`);
export const readyEndpoint = sandboxRef<string | undefined>(() => undefined);

// The manifest write ends minutes before the weights finish loading. Keep its run until the server answers, even
// when the lane that watched the write closed in between. Only a model that serves chat gets a chat hand-off.
export const startLocalModelWatch = (refresh = refreshConnections): void => {
    const { capabilities } = useCapabilities();
    const run = computed(() => operationAt(LOCAL_ADD()));
    const added = computed(() => run.value?.value);
    const entry = computed(() => {
        const model = added.value?.model;
        return model === undefined ? undefined : capabilities.value.find((row) => row.kind === `localmodel` && row.config[`model`] === model);
    });
    watch(
        [() => added.value?.model, () => entry.value?.id, () => entry.value?.status.state, () => run.value?.state],
        ([, id, state, phase]) => {
            if (phase === `running`) {
                readyEndpoint.value = undefined;
            }
            const started = added.value;
            if (started === undefined) {
                return;
            }
            if (id === undefined || state === `pending`) {
                readyEndpoint.value = undefined;
                return;
            }
            dismissOperation(LOCAL_ADD());
            if (state === `active`) {
                void refresh();
                useNotifications().queue({ tone: `done`, title: `${started.label} · ${t(`connect.localModelLane.ready`)}` });
                if (started.chat) {
                    readyEndpoint.value = `endpoint/${id}`;
                }
            }
        },
        { immediate: true },
    );
};
