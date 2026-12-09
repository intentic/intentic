<script setup lang="ts">
import { SandboxResourcesDialog } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { engineMemoryGib, type ResourcesForm } from "@intentic/ui/sandbox-resources";
import { computed, ref } from "vue";
import { useSelfResources } from "../../../../models/sandbox/devices/useSelfResources";

/* The other way past a low-memory hold, where this machine can reshape the sandbox: raise its memory first, which ic does in the running sandbox with no restart (2026-12-09), while the held message waits. Said after the why it answers, in the held line's cause slot. */

const t = useT();
const selfResources = useSelfResources();

// GiB offered above the container's cap: enough for the gibibyte a turn must find free, short of handing over the machine.
const MEMORY_STEP_GIB = 4;
// The cap the form opens on, bounded by the engine's size; undefined when nothing is left to raise, or no cap to raise.
const suggestedGib = computed(() => {
    const bytes = selfResources.current.value?.memoryBytes;
    const now = bytes === undefined ? undefined : Math.floor(bytes / 1024 ** 3);
    const engine = engineMemoryGib(selfResources.engine.value);
    return now === undefined || engine === undefined || engine <= now ? undefined : Math.min(now + MEMORY_STEP_GIB, engine);
});
const offered = computed(() => selfResources.reshapable.value && suggestedGib.value !== undefined);

const resizing = ref(false);
// The machine's answer, or the reconnect when ic restarted the sandbox instead; only a refusal the machine sent is a sentence.
// The reshape is one run for this sandbox whichever surface started it, so the Overview's refusal is said here too.
const failed = computed(() => {
    const failure = selfResources.failure.value;
    return failure === undefined ? undefined : (failure.detail ?? failure.title);
});
const apply = async (resources: ResourcesForm): Promise<void> => {
    resizing.value = false;
    await selfResources.apply(resources);
};
</script>

<template>
    <template v-if="offered">
        <!-- A clause of the why it stands after ("Low memory · Raise to 21 GiB", ChatHeldStatus's cause), so its own dot. -->
        <span aria-hidden="true">·</span>
        <button
            type="button"
            class="touch-target shrink-0 font-medium text-link hover:underline disabled:cursor-default disabled:text-subtle disabled:hover:no-underline"
            :disabled="selfResources.applying.value"
            v-tooltip.top="{ title: t(`chat.chatHeld.noRestart`), note: t(`chat.chatHeld.messageWaits`) }"
            @click="resizing = true"
        >
            {{ t(`chat.chatHeld.raiseMemory`, { gib: suggestedGib }) }}
        </button>
        <SandboxResourcesDialog
            :open="resizing"
            :name="selfResources.slug.value ?? ``"
            :current="selfResources.current.value"
            :engine="selfResources.engine.value"
            :suggest-memory-gib="suggestedGib"
            :self-warning="true"
            @cancel="resizing = false"
            @apply="apply"
        />
    </template>
    <span v-if="failed !== undefined" role="alert" class="w-full text-warning">{{ failed }}</span>
</template>
