<script setup lang="ts">
import { computed, onUnmounted, watch } from "vue";
import { useRoute } from "vue-router";
import { announceWorkspaceShown } from "../../../app/environments/desktopShown";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { daemonTooOld } from "../../../client/sandbox/daemon/useDaemonVersion";
import { stuckBoot } from "../../../client/sandbox/useDaemonBoot";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { isAccountRoute } from "../../../lib/routes/home";
import PaneFreshness from "../../../workbench/notifications/PaneFreshness.vue";
import { stillWaking } from "../overview/availability";
import { pageArea } from "./pageArea";
import { useGateHold } from "./switching/gateHold";
import SandboxConnecting from "./SandboxConnecting.vue";
import SandboxTooOld from "./SandboxTooOld.vue";
import SandboxUnauthorized from "./SandboxUnauthorized.vue";
import { sandboxWait } from "./wait/sandboxWait";
import { useSandboxGateState } from "./workspaceShown";
import SandboxMoving from "../placement/SandboxMoving.vue";
import { useHandover } from "../placement/useSandboxMove";

// The sandbox-readiness gates shared by both shells: denied (403), too old for this app, and not usable yet, from its
// first dial to the end of its boot. Once a sandbox has a cached snapshot, transient failures leave the live view mounted,
// and only exact unreachability gates it; the account-mismatch nudge and busy pill are conditions drawn in the
// notification lane instead.

// `covered`: something else stands over the page, so what it shows is nobody's to be told about.
const { covered = false } = defineProps<{ covered?: boolean }>();

const route = useRoute();
// A page drawn from one part of the sandbox is let through once that part is open, whatever else is still starting.
const { denied, gated, availability, shown: shownSandbox } = useSandboxGateState(() => pageArea(route));
// Both shells share this gate. Personal settings stay reachable while sandbox setup or recovery is unfinished.
const accountPage = computed(() => isAccountRoute(route));
const shownWorkspace = computed(() => accountPage.value ? undefined : shownSandbox.value);
// A first connect's own wait (starting, warming, nothing refused) keeps everything but its ground back a moment
// (switching/gateHold.ts), so a switch to a sandbox that answers within a second goes straight from one page to the other.
// Not one known to be asleep: that takes seconds whatever happens, and a press answered by nothing for the first of them
// reads as a press that missed (2026-12-23). Nor one stuck in its boot, which has something to say.
const { connection } = useSandbox();
const quietWait = computed(
    () => (availability.value === `starting` || availability.value === `warming`) && stillWaking(connection.value) && sandboxWait.value?.wake !== true && stuckBoot.value === undefined,
);
const held = useGateHold(
    // The gate stands in front of the window's own sandbox, which a switch replaces
    () => (gated.value && !accountPage.value ? (activeSandboxId.value ?? ``) : undefined),
    () => quietWait.value,
);
// This sandbox moving to another of the owner's computers: from the handover until it answers and is read again, the
// move is what the window shows, in place of the connecting gate and the stale page alike (moveReturn.ts).
const moving = useHandover();

// The desktop app waits on this page, put up out of sight for a folder's new sandbox, to say it shows that sandbox
// before it calls the folder ready (desktop.ts `announceWorkspaceShown`): connected, its workspace painted, nothing
// gating it. Said a moment after it holds, so the routes under the gate have drawn too, and only if it still holds.
const SHOWN_AFTER_MS = 250;
let saying: ReturnType<typeof setTimeout> | undefined;
watch(
    shownWorkspace,
    (sandbox) => {
        clearTimeout(saying);
        if (sandbox !== undefined) {
            saying = setTimeout(() => {
                if (shownWorkspace.value === sandbox) {
                    announceWorkspaceShown(sandbox);
                }
            }, SHOWN_AFTER_MS);
        }
    },
    { immediate: true },
);
onUnmounted(() => clearTimeout(saying));
</script>

<template>
    <slot v-if="accountPage" />
    <SandboxUnauthorized v-else-if="denied" />
    <!-- A daemon older than the oldest this app supports: one page that says so and offers the update, rather than every
         page failing on its own. Before warming, since its hello already named the version; established or not. -->
    <SandboxTooOld v-else-if="daemonTooOld" />
    <div v-else-if="moving" class="flex min-h-0 min-w-0 flex-1 flex-col motion-safe:animate-[ui-fade-in_200ms_ease-out_both]">
        <SandboxMoving :handover="moving" />
    </div>
    <div v-else class="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <!-- What stays mounted through a stall is the last answers it had: the frame says when they may be out of date. -->
        <PaneFreshness v-if="!gated" :quiet="covered"><slot /></PaneFreshness>
        <!-- A first connection with no workspace yet gates; an established one stays mounted with live actions disabled. The
             gate lies over the page rather than in its place, so it lifts from a page already drawn: the ring closes, and the
             ground it stood on, which is the board's own, gives way to it. Held, only that ground shows. -->
        <Transition leave-active-class="gate-leaving pointer-events-none transition-opacity ease-out" leave-to-class="opacity-0">
            <!-- `gate-leaving` closes the ring first (wait/SandboxWait.vue); held, there is none to wait for. -->
            <div
                v-if="gated"
                class="absolute inset-0 z-30 flex min-h-0 min-w-0 flex-col delay-200 duration-300 data-[gate-held]:delay-0 data-[gate-held]:duration-200"
                :aria-hidden="held ? true : undefined"
                :data-gate-held="held ? `` : undefined"
            >
                <SandboxConnecting ground :held="held" />
            </div>
        </Transition>
    </div>
</template>
