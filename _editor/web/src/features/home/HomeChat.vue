<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Button, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { areaReachable } from "../../client/sandbox/wake/sandboxAway";
import type { Conversation } from "../../models/conversations/session/conversation";
import { homeBesideTabs } from "../../models/conversations/tabs/openChats";
import { askHome, homeConversation, homeConversationFor, homeShownFor, homeTalking, knownHome, workConversationFor } from "../../models/home/homeChat";
import { registry } from "../../models/fleet/useAgents-registry";
import ChatPane from "../chat/panel/ChatPane.vue";
import HomeChatSlot from "./HomeChatSlot.vue";
import HomeDetour from "./HomeDetour.vue";
import HomeRoom from "./room/HomeRoom.vue";
import HomeTalkBack from "./room/HomeTalkBack.vue";
import { homeViewOf } from "../../lib/routes/homeDetour";
import { homeTalkOf } from "../../lib/routes/homeTalk";
import { useTier } from "../../client/sandbox/useTier";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import HomeNoSandbox from "./HomeNoSandbox.vue";
import SandboxConnecting from "../sandbox/gates/SandboxConnecting.vue";
import SandboxTooOld from "../sandbox/gates/SandboxTooOld.vue";
import { useGateHold } from "../sandbox/gates/switching/gateHold";
import { sandboxWait } from "../sandbox/gates/wait/sandboxWait";
import { stillWaking } from "../sandbox/overview/availability";
import SandboxOutdatedNotice from "../../parts/sandbox/SandboxOutdatedNotice.vue";
import { daemonTooOld } from "../../client/sandbox/daemon/useDaemonVersion";
import { folderSurface, readFailure, supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { sandboxEntryPath } from "../../models/sandbox/sandboxScreen";

const t = useT();
const sandbox = useSandbox();
// A view of this sandbox's own shown where the chat is (lib/routes/homeDetour.ts): the chat stays mounted underneath,
// hidden, so going back finds its draft, its scroll and its pane as they were.
const route = useRoute();
const router = useRouter();
const shownView = computed(() => homeViewOf(route.query));
const noSandbox = computed(() => switchableSandboxes(sandbox.sandboxes.value).length === 0);
const { mobile } = useDevice();
const conversation = shallowRef<Conversation>();
// Why the home conversation did not open, in the words of whatever refused it; undefined while nothing has failed.
const failure = shallowRef<string>();
const retry = shallowRef(0);
// The panel the page lends draws exactly this one (models/home/homeChat.ts), and the sandbox it belongs to is said to be
// on screen, which is what a new sandbox's first start waits on (newSandbox/HomeNewSandbox.vue).
watch(
    conversation,
    (open) => {
        homeConversation.value = open;
        homeShownFor.value = open === undefined ? undefined : sandbox.activeSandboxId.value;
    },
    { immediate: true },
);
onUnmounted(() => {
    homeBesideTabs.value = undefined;
    homeConversation.value = undefined;
    homeShownFor.value = undefined;
    homeTalking.value = undefined;
});
// The conversation shown whole in the room's place, as the address asks (lib/routes/homeTalk.ts): the assistant's own, or
// one doing a piece of the work, read from wherever it runs.
const talk = computed(() => homeTalkOf(route.query));
watch(
    [talk, conversation],
    async ([asked, home], _was, cleanup) => {
        let current = true;
        cleanup(() => {
            current = false;
        });
        const id = sandbox.activeSandboxId.value;
        if (asked === undefined || home === undefined || id === undefined) {
            homeTalking.value = undefined;
            return;
        }
        const { conversationId, sandboxId } = asked;
        const own = conversationId === undefined || (sandboxId === undefined && conversationId === home.conversationId);
        if (own) {
            homeTalking.value = home;
            return;
        }
        // The room stays up until it is there to show.
        const work = await workConversationFor(id, { conversationId, sandboxId });
        if (current) {
            homeTalking.value = work;
        }
    },
    { immediate: true },
);
// Until the home conversation opens, the home stands the sandbox's own wait in front of it (SandboxGate.vue): the scene
// while it wakes, boots or connects, and the cause with its ways back when something is wrong. Kept through the read of the
// conversation itself, which would otherwise be a third thing to look at, and held back as the gate's is, so a switch to a
// sandbox that answers in a moment shows none of it.
// Its conversations are all the home needs of the sandbox, whatever else of it is still starting.
const talks = computed(() => sandbox.reachable.value || areaReachable(`agents`));
const opening = computed(() => !talks.value || failure.value === undefined);
const held = useGateHold(
    () => (conversation.value === undefined && !noSandbox.value && opening.value ? (sandbox.activeSandboxId.value ?? ``) : undefined),
    () => stillWaking(sandbox.connection.value) && sandboxWait.value?.wake !== true,
);
// A SANDBOX TOO OLD FOR HOME. Home has no SandboxGate in front of it (shell/ShellDesktop.vue), so it stands the gate's
// too-old page itself for a daemon below the oldest this app supports. A daemon above that floor but from before home
// conversations (1.350.0) has no `agents.home` to ask: its hello lists none, and asking anyway answers a 404 no retry
// mends. Home became the first screen after that (1.361.0), so a sandbox left on an older release opened on a failure
// whose Retry could never work, and nothing said that the sandbox only needed updating, or how to get inside it, where
// everything else still works. A folder on this computer lacks routes by nature rather than by age, so no update is
// offered for it; its call fails and says why like any other.
const homeMissing = computed(() => !folderSurface.value && !supportsRoute(`agents.home`));
const tooOldForHome = computed(() => daemonTooOld.value || homeMissing.value);
const waiting = computed(
    () => conversation.value === undefined && homeTalking.value === undefined && shownView.value === undefined && !tooOldForHome.value && opening.value,
);
const enter = (): void => {
    const id = sandbox.activeSandboxId.value;
    if (id !== undefined) {
        void router.push(sandboxEntryPath(id));
    }
};
// What has not reached the workspace yet. Its person never lands anything (the daemon lands and commits whatever the home
// merged, turn-landing.ts homeOverride), so this says why, and presses nothing: a clash the home is sent back to resolve
// (`conflict`, the daemon's land/settle/resolve-conflict.ts), one only the person's own uncommitted edits make, which no rebase reaches, or work
// held for a maintainer because its person may not land here (`ready`, useTier `canLandHome`).
const { canLandHome } = useTier();
const homeCard = computed(() => registry.value.find((agent) => agent.id === conversation.value?.conversationId));
const heldLine = computed((): string | undefined => {
    const card = homeCard.value;
    if (card?.status === `conflict`) {
        const causes = card.conflictCauses ?? [];
        return causes.length > 0 && causes.every((cause) => cause === `workspace`) ? t(`home.heldYourEdits`) : t(`home.heldConflict`);
    }
    if (card?.status === `ready`) {
        return canLandHome.value ? t(`home.heldNextTurn`) : t(`home.heldForMaintainer`);
    }
    return undefined;
});
watch(
    () => [sandbox.activeSandboxId.value, talks.value, noSandbox.value, tooOldForHome.value, retry.value] as const,
    async ([id, reachable, empty, tooOld], _old, cleanup) => {
        let current = true;
        cleanup(() => {
            current = false;
        });
        failure.value = undefined;
        if (empty || id === undefined || !reachable || tooOld) {
            if (empty) {
                conversation.value = undefined;
            }
            return;
        }
        // Another sandbox's home is not this one's: nothing is said to be on screen until this one's is.
        if (homeShownFor.value !== id) {
            homeShownFor.value = undefined;
        }
        // Drawn at once from what is known, and asked again: the page arrives with its text area on it.
        const known = knownHome(id, t(`home.title`));
        conversation.value ??= known;
        // Only ever this sandbox's own: an account connected here changes nothing about another one's chat.
        homeBesideTabs.value = known;
        try {
            const home = await askHome(id);
            if (!current) {
                return;
            }
            conversation.value = homeConversationFor(id, home, t(`home.title`));
            homeBesideTabs.value = conversation.value;
        } catch (error) {
            if (current) {
                failure.value = readFailure(error);
            }
        }
    },
    { immediate: true },
);
</script>

<template>
    <HomeNoSandbox v-if="noSandbox" />
    <section v-else class="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <!-- No top bar over the chat (a sandbox name, status, Open button), by the owner's decision (it came back once already): the
             rail's tile already names the sandbox, double-click or Enter on it goes inside, and the line under the composer
             names it again with the same way in (chat/panel/pane/HomeDoor.vue). -->
        <HomeDetour v-if="shownView" :view="shownView" />
        <!-- A conversation shown whole: a desktop lends the shell's chat panel this page (HomeChatSlot.vue); a phone, with no
             panel above its router, draws the pane itself on the chat's own surface. Hidden, never unmounted, while a view
             stands in its place, as the room is. -->
        <div v-if="homeTalking" v-show="!shownView" class="relative flex min-h-0 flex-1 flex-col max-md:bg-card">
            <HomeTalkBack :conversation="homeTalking" :sandbox-id="talk?.sandboxId" />
            <HomeChatSlot v-if="!mobile" :key="`${sandbox.activeSandboxId.value}:${homeTalking.conversationId}`" />
            <div v-else class="ground-card flex min-h-0 flex-1 bg-card">
                <ChatPane :key="homeTalking.conversationId" :conversation="homeTalking" :focused="true" :closable="false" />
            </div>
        </div>
        <HomeRoom
            v-else-if="conversation"
            v-show="!shownView"
            :key="`${sandbox.activeSandboxId.value}:${conversation.conversationId}`"
            :conversation="conversation"
            :held="heldLine"
        />
        <!-- Before the waits, as SandboxGate orders them: the hello already named the version and the routes, and an update
             that restarts the sandbox is followed on the update's own page rather than a connecting one. -->
        <div v-else-if="!shownView && daemonTooOld" class="flex min-h-0 flex-1 overflow-auto">
            <SandboxTooOld />
        </div>
        <div v-else-if="!shownView && homeMissing" class="flex flex-1 items-start justify-center p-6" data-home-too-old>
            <div class="flex w-full max-w-md flex-col items-start gap-3">
                <SandboxOutdatedNotice :missing="t(`home.tooOld`)" />
                <Button tier="boring" size="small" :label="t(`chat.homeDoor.openNamed`, { name: sandbox.active.value?.name ?? `` })" @click="enter" />
            </div>
        </div>
        <div v-else-if="!shownView && !opening" class="flex flex-1 items-start justify-center p-6">
            <div class="max-w-md text-sm text-muted" role="status">
                <p>
                    {{ t(`home.failed`) }}
                    <button type="button" :class="ui.textButton({ dotted: true, inline: true }, `ml-3`)" @click="retry++">{{ t(`home.retry`) }}</button>
                </p>
                <p class="mt-1 text-xs">{{ failure }}</p>
            </div>
        </div>
        <!-- Over the room and on the room's own picture, as a sandbox's gate lies over its board (SandboxGate.vue): the picture
             is there from the first frame, and what lifts off it shows a room already drawn. -->
        <Transition leave-active-class="gate-leaving pointer-events-none transition-opacity ease-out" leave-to-class="opacity-0">
            <div
                v-if="waiting"
                class="absolute inset-0 z-30 flex min-h-0 min-w-0 flex-col delay-200 duration-300 data-[gate-held]:delay-0 data-[gate-held]:duration-200"
                :data-gate-held="held ? `` : undefined"
            >
                <SandboxConnecting ground :held="held" />
            </div>
        </Transition>
    </section>
</template>
