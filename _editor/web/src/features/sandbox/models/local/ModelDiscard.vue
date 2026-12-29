<script setup lang="ts">
import { ConfirmDialog } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useOperation } from "../../../../workbench/operations/operations";
import { deleteLocalModelWeights } from "../useLocalModelFit";
import { type DiscardAsk, MODEL_DISCARD } from "./modelDiscard";

// The question before a local model is taken back, naming what is lost, and the taking back itself: the connection that
// runs it, then its weights, gigabytes that nothing else gives back.

const t = useT();

const asked = defineModel<DiscardAsk | undefined>({ required: true });

const { remove } = useCapabilities();
const discarding = useOperation<void>(MODEL_DISCARD);

const words = computed(() => {
    if (asked.value === undefined) {
        return undefined;
    }
    const { label, size, entry } = asked.value;
    return entry === undefined
        ? {
              header: t(`connect.localModelLane.deleteHeader`, { label }),
              body: t(`connect.localModelLane.deleteBody`, { size }),
              confirm: t(`connect.localModelLane.delete`),
          }
        : {
              header: t(`connect.localModelLane.removeHeader`, { label }),
              body: t(`connect.localModelLane.removeBody`, { size }),
              confirm: t(`connect.localModelLane.remove`),
          };
});

const discard = async (): Promise<void> => {
    const target = asked.value;
    asked.value = undefined;
    if (target === undefined || discarding.busy.value) {
        return;
    }
    const { label } = target;
    await discarding.run({
        what: t(`connect.localModelLane.removing`, { label }),
        tag: target.model,
        done: () => t(`connect.localModelLane.removed`, { label }),
        failed: t(`connect.localModelLane.couldntRemove`, { label }),
        task: async () => {
            if (target.entry !== undefined) {
                await remove.mutateAsync(target.entry.id);
            }
            await deleteLocalModelWeights(target.model);
        },
    });
};
</script>

<template>
    <ConfirmDialog
        :open="words !== undefined"
        :header="words?.header ?? ``"
        :description="words?.body"
        :confirm-label="words?.confirm ?? ``"
        confirm-icon="trash"
        destructive
        @cancel="asked = undefined"
        @confirm="discard"
    />
</template>
