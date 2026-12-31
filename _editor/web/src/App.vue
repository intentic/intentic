<!-- Root shell: router outlet, the session runtime, and app-global overlays not owned by any route (sign-in gate, model picker). -->
<script setup lang="ts">
import AiLiteracyNotice from "./features/sandbox/ai-literacy/AiLiteracyNotice.vue";
import HostModelPicker from "./features/chat/models/host/HostModelPicker.vue";
import ForeignPressConfirm from "./parts/fleet/ForeignPressConfirm.vue";
import { computed, nextTick, onMounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuth } from "./client/auth/useAuth";
import { HANDOFF_ROUTE } from "./features/auth/handoffSpent";
import { useSandbox } from "./client/sandbox/useSandbox";
import ViewBoundary from "./components/crash/ViewBoundary.vue";
import NotificationHost from "./workbench/notifications/NotificationHost.vue";
import SignInWall from "./features/sandbox/gates/SignInWall.vue";
import SignInDialog from "./features/auth/SignInDialog.vue";
import { askSignIn } from "./features/auth/signInDialog";
import { desktopWorkspace } from "./app/environments/desktopWorkspace";
import { firstRouteMounted } from "./lib/windows/firstScreenDrawn";
import { dismissBootFrame } from "./lib/windows/bootFrame";
import WindowControls from "./workbench/window/WindowControls.vue";
import WorkspaceRuntime from "./shell/WorkspaceRuntime.vue";
import LocalRuntime from "./local/LocalRuntime.vue";
import { localFace } from "./app/environments/local";
import { toTop } from "./lib/routes/links";

const { user, signingOut } = useAuth();
const { activeSandboxId } = useSandbox();
const router = useRouter();
// A window on a folder of the user's own disk keeps only the file stream alive (local/LocalRuntime.vue).
const local = localFace() !== undefined;
// The desktop app's sign-in tab, in the reader's own browser, is a hand-off that exists to be closed: the workspace's
// runtime mounted there opened the sandbox's event stream, its queries and a chat panel in it, restored tabs included.
const route = useRoute();
const workspaceTab = computed(() => route.name !== HANDOFF_ROUTE);

// The desktop app's workspace asks for a sign-in in a dialog over the view rather than on /login (features/auth/signInDialog.ts).
const signsInInPlace = desktopWorkspace();

// The first route's screen mounted, which the desktop app waits for (with what that screen still holds back) before it
// shows a face it has just built: the root, and the bar in it, are up well before (lib/windows/firstScreenDrawn.ts). A
// first navigation that fails draws what it draws, which is the screen then. index.html's boot frame stands until this
// moment too (lib/windows/bootFrame.ts), since until it the mounted app has drawn nothing of its own.
onMounted(() => {
    void router
        .isReady()
        .then(
            () => nextTick(),
            // the router reports its own failed navigation; the screen is whatever it drew
            () => undefined,
        )
        .then(() => {
            dismissBootFrame();
            firstRouteMounted();
        });
});

// A confirmed platform 401, server-side expiry, or another tab signing out clears the shared user ref. The
// runtime above the route unmounts immediately; move the stale shell itself to login as the same global event. In the
// desktop app the view stays where it was, under the dialog asking for the sign-in again: the window has no address bar
// to get back to it by. A sign-out the reader asked for leaves by its own road (afterSignOut.ts), with nothing to ask.
watch(user, (current, previous) => {
    if (current !== null || previous === null) {
        return;
    }
    if (!signsInInPlace) {
        void router.replace(toTop(`login`));
        return;
    }
    if (!signingOut()) {
        askSignIn(route.fullPath, `lapsed`);
    }
});
</script>

<template>
    <!-- Each route is a whole window: the shell, a panel, screen or app popped out into its own, the sign-in. -->
    <ViewBoundary :at="route.path" :parts="false" class="h-screen"><RouterView /></ViewBoundary>
    <WorkspaceRuntime v-if="user && activeSandboxId && !local && workspaceTab" />
    <LocalRuntime v-if="user && activeSandboxId && local" />
    <SignInWall />
    <SignInDialog v-if="signsInInPlace" />
    <HostModelPicker />
<!-- THE QUESTION BEFORE DECIDING WHAT BECOMES OF SOMEBODY ELSE'S CONVERSATION, one for every surface that asks it (models/fleet/presses/foreignPress.ts). -->
    <ForeignPressConfirm />
    <AiLiteracyNotice v-if="user && activeSandboxId && !local && workspaceTab" />
<!-- THE ONE LANE. -->
    <NotificationHost />
<!-- THE WINDOW'S OWN THREE BUTTONS, in the app's top row, inside the desktop app and nowhere else (workbench/window/WindowControls.vue). -->
    <WindowControls />
</template>
