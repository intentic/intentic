<!-- THE READER'S OWN APPS, in the middle of Intentic OS's bar (OsBar.vue): the reader first, then their own sandbox's apps
     (personalSandbox.ts, OsPersonalApps.vue), then the web. The avatar says these are the reader's own, carried from
     sandbox to sandbox: a press opens their sandbox, resting on it raises the account's menu (AccountPanel.vue), which
     also says which sandbox is theirs and lets them choose another. Until 2026-11-29 these stood in a dock along the foot
     of the screen; the owner had them brought up into the bar, so the screen keeps one thin strip of chrome. -->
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
import OsPersonalApps from "./OsPersonalApps.vue";

const t = useT();
const sandbox = useSandbox();
const { user } = useAccount();
// This computer's own window reaches no sandbox's daemon, so it has no apps of the reader's sandbox to list: there the
// group holds the reader and the web, and the avatar still opens their sandbox.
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
    <nav class="flex items-center gap-0.5" :aria-label="t(`shell.os.yourApps`)">
        <span class="icon-rail-tile flex items-center justify-center">
            <!-- Signed out, This computer's window puts its sign-in here, as its rail's foot does (local/LocalShell.vue). -->
            <slot v-if="user === null" name="signIn"></slot>
            <AccountPanel v-else place="bar" :press="personal === undefined ? undefined : openPersonal">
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
        <span class="mx-1 h-3.5 w-px bg-current opacity-20" aria-hidden="true"></span>
        <OsPersonalApps v-if="personal !== undefined && !local" :key="personal.id" :sandbox-id="personal.id" :sandbox-name="personal.name" />
        <button
            type="button"
            class="icon-rail-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content"
            :aria-label="t(`shell.os.web`)"
            v-tooltip.bottom="t(`shell.os.web`)"
            @click="openWeb"
        >
            <Icon name="globe" class="icon-rail-glyph" aria-hidden="true" />
        </button>
    </nav>
</template>
