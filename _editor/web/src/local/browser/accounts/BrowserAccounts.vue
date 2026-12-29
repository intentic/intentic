<!-- THE PERSON'S OTHER ACCOUNTS (the app's src-tauri/src/browser/accounts.rs), so a site they are signed in to twice is open with
     both at once. Listed out of the browser's menu, to be renamed and taken away; one is named wherever a page is to open with
     one that is not there yet, and then it does. Nobody has to make one before they need it. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, ConfirmDialog, Icon, InlineRename, Modal, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import type { LocalBrowserHost, LocalBrowserOtherAccount, LocalBrowserUnnamed } from "../../../app/environments/localHost";
import AccountMark from "../../../features/browsers/strip/AccountMark.vue";
import { accountFaces } from "./accountMark";

const { host, accounts, menu } = defineProps<{
    host: Pick<LocalBrowserHost, `act` | `addAccount` | `renameAccount` | `removeAccount` | `onNameAccount`>;
    accounts: readonly LocalBrowserOtherAccount[];
    /** What the list opens from. */
    menu: HTMLElement | undefined;
}>();

/** The longest name the app keeps. */
const LONGEST = 24;

const t = useT();
const listed = ref(false);
const faces = computed(() => accountFaces(accounts));

const openWith = async (account: number, wanted: LocalBrowserUnnamed | undefined): Promise<void> => {
    listed.value = false;
    await host.act(
        wanted === undefined
            ? { do: `open`, account }
            : { do: `as`, id: wanted.tab, account, ...(wanted.url === undefined ? {} : { url: wanted.url }) },
    );
};

const isTaken = (name: string, by?: number): boolean =>
    accounts.some((held) => held.id !== by && held.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
const rename = async (account: LocalBrowserOtherAccount, to: string): Promise<void> => {
    if (isTaken(to, account.id)) {
        throw new Error(t(`local.browser.accounts.taken`));
    }
    await host.renameAccount(account.id, to);
};

const failed = ref<string>();
const working = ref(false);
const run = async (does: () => Promise<void>): Promise<void> => {
    failed.value = undefined;
    working.value = true;
    try {
        await does();
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        working.value = false;
    }
};

/* ONE TO BE NAMED, and what it opens. */
const naming = shallowRef<{ readonly wanted: LocalBrowserUnnamed | undefined }>();
const name = ref(``);
const ask = (wanted?: LocalBrowserUnnamed): void => {
    listed.value = false;
    [name.value, failed.value] = [``, undefined];
    naming.value = { wanted };
};
const add = (): Promise<void> =>
    run(async () => {
        const wanted = naming.value?.wanted;
        if (isTaken(name.value)) {
            throw new Error(t(`local.browser.accounts.taken`));
        }
        await openWith(await host.addAccount(name.value), wanted);
        naming.value = undefined;
    });

/* ONE TO BE TAKEN AWAY. */
const leaving = shallowRef<LocalBrowserOtherAccount>();
const askToRemove = (account: LocalBrowserOtherAccount): void => {
    listed.value = false;
    failed.value = undefined;
    leaving.value = account;
};
const remove = ({ id }: LocalBrowserOtherAccount): Promise<void> =>
    run(async () => {
        await host.removeAccount(id);
        leaving.value = undefined;
    });

let stop = (): void => {};
onMounted(() => (stop = host.onNameAccount(ask)));
onBeforeUnmount(() => stop());
defineExpose({ open: () => (listed.value = true), ask });
</script>

<template>
    <AnchoredOverlay v-model="listed" :anchor="menu" side="bottom" cross="end">
        <div class="flex w-72 flex-col gap-2 p-3" role="dialog" :aria-label="t(`local.browser.accounts.title`)">
            <div>
                <div class="text-xs font-medium text-content">{{ t(`local.browser.accounts.title`) }}</div>
                <div class="text-2xs text-muted">{{ t(`local.browser.accounts.each`) }}</div>
            </div>
            <ul v-if="accounts.length > 0" class="flex max-h-72 flex-col overflow-y-auto">
                <li v-for="account in accounts" :key="account.id" class="flex h-8 items-center gap-1.5 text-xs text-content" data-browser-account>
                    <span class="flex w-5.5 shrink-0 justify-center">
                        <AccountMark v-if="faces.get(account.id)" :account="faces.get(account.id)!" />
                    </span>
                    <InlineRename
                        class="flex-1"
                        :value="account.name"
                        :write="(to) => rename(account, to)"
                        :label="t(`local.browser.accounts.name`)"
                        :maxlength="LONGEST"
                    />
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true })"
                        :aria-label="t(`local.browser.accounts.newTab`, { name: account.name })"
                        v-tooltip.bottom="t(`browsers.browsers.newTab`)"
                        @click="openWith(account.id, undefined)"
                    >
                        <Icon name="plus" class="text-2xs" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true, tone: `danger` })"
                        :aria-label="t(`local.browser.accounts.removeNamed`, { name: account.name })"
                        v-tooltip.bottom="t(`ui.action.delete`)"
                        @click="askToRemove(account)"
                    >
                        <Icon name="trash" class="text-2xs" />
                    </button>
                </li>
            </ul>
            <Button size="small" tier="boring" class="self-start" :label="t(`local.browser.accounts.new`)" @click="ask()">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </div>
    </AnchoredOverlay>

    <Modal
        v-if="naming"
        :open="true"
        size="sm"
        :header="t(`local.browser.accounts.new`)"
        @update:open="naming = undefined"
    >
        <form class="flex flex-col gap-3" @submit.prevent="add">
            <label class="flex flex-col gap-1.5">
                <span class="ui-field-label">{{ t(`local.browser.accounts.name`) }}</span>
                <input
                    v-model="name"
                    type="text"
                    autofocus
                    autocomplete="off"
                    spellcheck="false"
                    :maxlength="LONGEST"
                    :placeholder="t(`local.browser.accounts.example`)"
                    :class="ui.input()"
                />
            </label>
            <Notice v-if="failed" tone="danger">{{ failed }}</Notice>
        </form>
        <template #footer>
            <Button tier="quiet" :label="t(`ui.action.cancel`)" @click="naming = undefined" />
            <Button tier="accent" :label="t(`ui.action.open`)" :disabled="name.trim() === ``" :loading="working" @click="add" />
        </template>
    </Modal>

    <ConfirmDialog
        :open="leaving !== undefined"
        :header="t(`local.browser.accounts.removeAsked`, { name: leaving?.name ?? `` })"
        :description="t(`local.browser.accounts.removeMeans`)"
        :confirm-label="t(`ui.action.delete`)"
        :loading="working"
        @cancel="leaving = undefined"
        @confirm="leaving && remove(leaving)"
    >
        <Notice v-if="failed" tone="danger">{{ failed }}</Notice>
    </ConfirmDialog>
</template>
