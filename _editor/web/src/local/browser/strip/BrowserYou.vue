<!-- WHOSE BROWSER THIS IS: the reader's own face at the strip's right end, under a press their account, where they are signed
     in, and what is theirs here (the passwords, this computer's settings on Intentic OS). Signed out, the way in stands in
     its place: said in words, since there is no face to press. None in a private window, which is nobody's. The app keeps
     the account (the desktop app's browser/editor.rs), so it is told here whether or not any sandbox can be reached. -->
<script setup lang="ts">
import { homePath, page } from "@intentic/sandbox-contract/app-routes";
import { AnchoredOverlay, Avatar, Button } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { joinOsBar } from "../../../shell/os/osBarPanels";
import { hasSystemSettings, openSystemSettings, osShell } from "../../../shell/os/osShell";
import { SIGN_IN_PATH } from "../places/sandboxPaths";

const { roster } = defineProps<{ roster: LocalBrowserRoster }>();
const emit = defineEmits<{
    /** A page of the editor's, where a web page goes. */
    go: [path: string];
    passwords: [];
}>();

const t = useT();
const account = computed(() => roster.account);
const name = computed(() => account.value?.name ?? account.value?.email ?? ``);
const where = computed(() => (osShell() ? t(`local.browser.you.onComputer`) : t(`local.browser.you.onBrowser`)));

const open = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const arrive = joinOsBar(`account`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => (open.value = false),
    surface: () => panel.value,
});
const from = (verb: () => void): void => {
    open.value = false;
    verb();
};
const toAccount = (): void => emit(`go`, homePath(undefined, page.account()));
const ROW = `flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs text-content transition-colors hover:bg-content/5`;
</script>

<template>
    <Button v-if="!roster.signedIn" size="small" tier="quiet" class="shrink-0" :label="t(`local.browser.you.signIn`)" @click="emit(`go`, SIGN_IN_PATH)" />
    <template v-else-if="account">
        <button
            ref="trigger"
            type="button"
            class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-content/10 focus-visible:outline-2 focus-visible:outline-primary-500 aria-expanded:bg-content/10"
            aria-haspopup="menu"
            :aria-expanded="open"
            :aria-label="t(`shell.words.account`)"
            v-tooltip.bottom="open ? undefined : { title: name, note: where }"
            @pointerenter="arrive"
            @click="open = !open"
        >
            <Avatar :size="22" :name="name" :src="account.image ?? null" aria-hidden="true" />
        </button>
        <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="end" restore-focus>
            <div ref="panel" class="flex w-64 flex-col p-1">
                <div class="flex items-center gap-2.5 px-2 pb-2 pt-1.5">
                    <Avatar :size="32" :name="name" :src="account.image ?? null" aria-hidden="true" />
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-medium text-content">{{ name }}</p>
                        <p v-if="account.name !== undefined" class="truncate text-2xs text-muted">{{ account.email }}</p>
                        <p class="truncate text-2xs text-muted">{{ where }}</p>
                    </div>
                </div>
                <button type="button" :class="ROW" @click="from(toAccount)">
                    <Icon name="user" class="shrink-0 text-2xs text-muted" />
                    <span class="min-w-0 flex-1 truncate">{{ t(`shell.words.account`) }}</span>
                </button>
                <button type="button" :class="ROW" @click="from(() => emit(`passwords`))">
                    <Icon name="key" class="shrink-0 text-2xs text-muted" />
                    <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.passwords`) }}</span>
                </button>
                <button v-if="hasSystemSettings()" type="button" :class="ROW" @click="from(() => openSystemSettings())">
                    <Icon name="sliders-h" class="shrink-0 text-2xs text-muted" />
                    <span class="min-w-0 flex-1 truncate">{{ t(`shell.os.systemSettings`) }}</span>
                </button>
            </div>
        </AnchoredOverlay>
    </template>
</template>
