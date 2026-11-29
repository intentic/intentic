<!-- INTENTIC OS'S DOCK (osShell.ts), at the foot of the screen in every sandbox's Space: the reader first, then their own
     sandbox's apps (personalSandbox.ts, OsDockApps.vue), then the web. The avatar says these are the reader's own,
     carried from sandbox to sandbox: a press opens their sandbox, resting on it raises the account's menu
     (AccountPanel.vue), which also says which sandbox is theirs and lets them choose another. On a screen too short to
     spare its strip, the dock tucks below the edge and rises when the pointer reaches it. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { openDesktopLink } from "../../app/environments/desktop";
import { localFace } from "../../app/environments/local";
import { useAccount } from "../../client/auth/useAccount";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { chosenPersonalSandbox, personalSandboxOf } from "../../models/home/personalSandbox";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import AccountPanel from "../AccountPanel.vue";
import { openSandboxSpace } from "./osShell";
import OsDockApps from "./OsDockApps.vue";

const t = useT();
const sandbox = useSandbox();
const { user } = useAccount();
// This computer's own window reaches no sandbox's daemon, so it has no apps of the reader's sandbox to list: there the
// dock holds the reader and the web, and the avatar still opens their sandbox.
const local = localFace() !== undefined;
const boxes = computed(() => arrangedSandboxes(sandbox.sandboxes.value));
const personal = computed(() => personalSandboxOf(boxes.value, chosenPersonalSandbox.value));
const openPersonal = (): void => {
    if (personal.value !== undefined) {
        openSandboxSpace(personal.value.id);
    }
};
const choose = (id: string, close: () => void): void => {
    chosenPersonalSandbox.value = id;
    close();
};
const openWeb = (): void => openDesktopLink(`intentic://shell?open=web`);
</script>

<template>
    <div class="os-dock-row flex items-center justify-center" style="grid-area: dock">
        <nav class="os-dock flex items-center gap-1 rounded-2xl border border-line bg-card px-2 py-1.5 shadow-lg" :aria-label="t(`shell.os.dock`)">
            <span class="icon-rail-tile flex items-center justify-center">
                <!-- Signed out, This computer's window puts its sign-in here, as its rail's foot does (local/LocalShell.vue). -->
                <slot v-if="user === null" name="signIn"></slot>
                <AccountPanel v-else place="dock" :press="personal === undefined ? undefined : openPersonal">
                    <template #lead="{ close }">
                        <div v-if="boxes.length > 0" role="group" :aria-label="t(`shell.os.yourSandbox`)">
                            <div class="px-2 pb-1 pt-1.5 text-2xs text-subtle">{{ t(`shell.os.yourSandbox`) }}</div>
                            <button
                                v-for="box in boxes"
                                :key="box.id"
                                type="button"
                                data-menu-row
                                :data-current="box.id === personal?.id || undefined"
                                class="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content transition-colors hover:bg-content/5"
                                :aria-pressed="box.id === personal?.id"
                                @click="choose(box.id, close)"
                            >
                                <span class="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded">
                                    <SandboxLogo :image="box.image ?? null" :name="box.name" />
                                </span>
                                <span class="min-w-0 flex-1 truncate">{{ box.name }}</span>
                                <Icon v-if="box.id === personal?.id" name="check" class="shrink-0 text-sm text-link" />
                            </button>
                            <div class="my-1 border-t border-line-subtle"></div>
                        </div>
                    </template>
                </AccountPanel>
            </span>
            <span class="mx-1 h-6 w-px bg-line" aria-hidden="true"></span>
            <OsDockApps v-if="personal !== undefined && !local" :key="personal.id" :sandbox-id="personal.id" :sandbox-name="personal.name" />
            <button
                type="button"
                class="icon-rail-tile flex shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-overlay hover:text-content"
                :aria-label="t(`shell.os.web`)"
                v-tooltip.top="t(`shell.os.web`)"
                @click="openWeb"
            >
                <Icon name="globe" class="icon-rail-glyph" aria-hidden="true" />
            </button>
        </nav>
    </div>
</template>

<style scoped>
.os-dock-row {
    padding-block: 0.5rem;
}

/* A dock's tiles are a little larger than the rail's: they are what a reader reaches for from anywhere. Divided out of
   --ui-scale as the rail's are (railFrame.ts), so the dock does not grow with the app's text size. */
.os-dock {
    --icon-rail-tile-size: calc(2.75rem / var(--ui-scale));
    --icon-rail-picture-size: calc(2.125rem / var(--ui-scale));
    --icon-rail-glyph-size: calc(1.375rem / var(--ui-scale));
}

/* Too short a screen to give the dock its strip: it waits just below the edge and rises while the pointer is there
   or the keyboard is in it, over whatever the sandbox shows. */
@media (max-height: 799px) {
    .os-dock-row {
        position: relative;
        height: 0.375rem;
        padding-block: 0;
        overflow: visible;
    }

    .os-dock {
        position: absolute;
        bottom: 0;
        transform: translateY(calc(100% - 0.375rem));
        transition: transform 150ms ease-out;
        z-index: 20;
    }

    .os-dock-row:hover .os-dock,
    .os-dock-row:focus-within .os-dock {
        transform: translateY(-0.5rem);
    }
}
</style>
