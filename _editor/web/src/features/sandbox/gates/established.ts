import { sandboxRef } from "@intentic/extension-api";
import { computed, type ComputedRef, watch } from "vue";
import { areaReady, daemonReady } from "../../../client/sandbox/useDaemonBoot";
import { registry } from "../../../models/fleet/useAgents-registry";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";

// A daemon that opens in areas answers for its files while the rest of it still starts, and the tree read then is no last
// visit: counted as one, it lifted a first visit's gate off a board nothing could be read for yet. So what there was to
// paint is settled as that part of the boot begins, and stands until the whole of it is over.
const partlyOpen = computed(() => !daemonReady.value && areaReady(`files`));
const before = sandboxRef<boolean | undefined>(() => undefined);

// Whether the active sandbox has something to paint before it answers: a workspace tree from the last visit, or a roster
// restored from it (useAgents-registry.ts), which is what a phone's board draws. The gate (SandboxGate.vue) and the
// notification lane read this one answer, so an outage is explained by exactly one of them: while they disagreed, a
// board painted from a restored roster was neither gated nor carded, and a sandbox that stopped answering said nothing.
export const useSandboxEstablished = (): ComputedRef<boolean> => {
    const { hasSnapshot } = useWorkspaceTree();
    const painted = computed(() => hasSnapshot.value || registry.value.length > 0);
    // Sync, so it is settled before the read that the open files let through can answer.
    watch(partlyOpen, (partly) => (before.value = partly ? (before.value ?? painted.value) : undefined), { immediate: true, flush: `sync` });
    return computed(() => (partlyOpen.value ? (before.value ?? painted.value) : painted.value));
};
