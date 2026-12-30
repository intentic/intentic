<!-- THE PASSWORDS APP, as any host mounts it with a PasswordsPort: the first run, then an index, a list and a password, with Requests and Settings in the same frame. -->
<script setup lang="ts">
import { Button, ConfirmDialog, Icon, messageOr, Modal, Notice, SearchBar, SegmentedControl, SplitView, ui, useNarrow, useNow } from "@intentic/extension-ui";
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { t } from "../i18n.js";
import { bringInRun } from "./browsers/bringInRun.js";
import BringInView from "./browsers/BringInView.vue";
import { type HiddenOffers, hideOffers, keepHiddenOffers, readHiddenOffers, storesToBringIn } from "./browsers/stores.js";
import FirstRun from "./FirstRun.vue";
import { provideComfort } from "./comfort.js";
import { filterKey, filterOf, indexCounts, recentlySaved, visibleItems } from "./model.js";
import PasswordDetail from "./PasswordDetail.vue";
import PasswordEditor from "./PasswordEditor.vue";
import PasswordIndex from "./PasswordIndex.vue";
import PasswordList from "./PasswordList.vue";
import type { PasswordsPort, PasswordStore, SandboxRef, VaultStatus } from "./port.js";
import type { PasswordsSelection } from "./selection.js";
import RemovedView from "./RemovedView.vue";
import RequestsView from "./RequestsView.vue";
import SettingsView from "./SettingsView.vue";
import { usePasswordsState } from "./state.js";
import ToastStack from "./ToastStack.vue";
import UnavailablePanel from "./UnavailablePanel.vue";
import { lockChipLine, nextUnlockLine } from "./words.js";

const { port, selection = {} } = defineProps<{ port: PasswordsPort; selection?: PasswordsSelection }>();
const emit = defineEmits<{ "update:selection": [selection: PasswordsSelection] }>();

const state = usePasswordsState(port);
const { status, items, requests, toasts } = state;
const ready = state.ready;
const now = useNow(true, 1000);
// Comfort asks for nothing, so nothing of a lock is drawn: no chip, no Unlock, no "Confirm on this computer".
const comfort = computed(() => ready.value?.posture === `comfort`);
provideComfort(comfort);

/* THE SELECTION, held here and told to the host, which may hand it back (a deep link, the back button). */
const SETTINGS = `settings`;
const current = ref(selection.filter ?? `all`);
const selected = ref<string | undefined>(selection.item);
const query = ref(selection.query ?? ``);
watch(
    () => selection,
    (next) => {
        current.value = next.filter ?? `all`;
        selected.value = next.item;
        query.value = next.query ?? ``;
    },
);
const tell = (): void => {
    emit(`update:selection`, {
        filter: current.value === `all` ? undefined : current.value,
        item: selected.value,
        query: query.value === `` ? undefined : query.value,
    });
};
watch(query, tell);

const filter = computed(() => filterOf(current.value));
const onSettings = computed(() => current.value === SETTINGS);
const onRequests = computed(() => filter.value.kind === `requests`);
const onRemoved = computed(() => filter.value.kind === `removed` && port.recentlyDeleted !== undefined);
const onBringIn = computed(() => filter.value.kind === `bring-in` && port.bringIn !== undefined);
// Removing is undoable where the vault keeps Recently deleted (a keyring from 2026-11-09 on) and the port can put it back.
const removedCount = computed(() => ready.value?.recentlyDeleted ?? 0);
const undoable = computed(() => ready.value?.recentlyDeleted !== undefined && port.undoRemove !== undefined);
const removedOne = (name: string, title: string): void => {
    if (undoable.value) {
        state.toastRemoved(name, title);
    }
    if (selected.value === name) {
        selected.value = undefined;
        detailOpen.value = false;
        tell();
    }
};
const visible = computed(() => visibleItems(items.value, filter.value, query.value));
const counts = computed(() => indexCounts(items.value, requests.value));
const recent = computed(() => (filter.value.kind === `fresh` || query.value !== `` ? [] : recentlySaved(items.value, now.value)));
const item = computed(() => items.value.find((candidate) => candidate.name === selected.value));

// Every sandbox an agent of which has access to something, named as the access names it, then the linked ones.
const knownSandboxes = computed((): SandboxRef[] => {
    const all = new Map<string, SandboxRef>();
    for (const sandbox of state.sandboxes.value) {
        all.set(sandbox.url, sandbox);
    }
    for (const access of items.value.flatMap((candidate) => candidate.access)) {
        all.set(access.sandbox.url, access.sandbox);
    }
    return [...all.values()];
});

const pick = (key: string): void => {
    current.value = key;
    // A password stays open while it is still in the list the reader moved to.
    if (selected.value !== undefined && !visibleItems(items.value, filterOf(key), query.value).some((candidate) => candidate.name === selected.value)) {
        selected.value = undefined;
    }
    tell();
};
const select = (name: string): void => {
    selected.value = name;
    tell();
};
const view = (name: string): void => {
    current.value = `all`;
    query.value = ``;
    select(name);
};

/* THE TWO COLUMNS OF THE BODY, list and password, side by side with room and one at a time without. */
const body = ref<HTMLElement | undefined>(undefined);
const narrow = useNarrow(body, 40);
const detailOpen = ref(false);
const open = (name: string): void => {
    select(name);
    detailOpen.value = true;
};
const showDetail = computed(() => !narrow.value || detailOpen.value);
const showList = computed(() => !narrow.value || !detailOpen.value || item.value === undefined);

/* KEYS: Ctrl+K (⌘K on a Mac) and `/` reach the search while the app has the focus; Esc clears it. ⌃K on a Mac is a
   text field's kill-to-end-of-line, so it stays the field's. */
const search = ref<{ focus: () => void } | undefined>(undefined);
const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const onKey = (event: KeyboardEvent): void => {
    const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (primary && event.key.toLowerCase() === `k`) {
        event.preventDefault();
        event.stopPropagation();
        search.value?.focus();
    }
};

/* NEW. A password that exists is changed where its detail shows it (PasswordDetail.vue); only a new one has a form. */
const creating = ref(false);
const saved = async (name: string): Promise<void> => {
    creating.value = false;
    await state.load();
    view(name);
};

/* THE LOCK. An unlock that lasts days says the day it locks; Lock says what the next unlock asks for, since it forgets
   the unlock that would have lasted. */
const lockChip = computed(() => {
    const vault = ready.value;
    if (vault === undefined || comfort.value) {
        return undefined;
    }
    return vault.locked ? t(`app.lock.locked`) : lockChipLine(vault.unlockedUntil, now.value);
});
const lockCost = computed(() => (ready.value === undefined ? undefined : nextUnlockLine(ready.value.unlock, platform.value)));
// Where an unlock does not last for days, it lasts the auto-lock's minutes (the agent's own default was an hour).
const unlockNow = async (): Promise<void> => {
    // settings that cannot be read leave the keyring's own length of an unlock
    const settings = await port.settings().catch(() => undefined);
    await port.unlock(settings === undefined || (settings.keepUnlockedDays ?? 0) > 0 ? undefined : settings.autoLockMinutes);
};
const lockError = ref<string | undefined>(undefined);
const locking = ref(false);
// Busy until the status is read again, not only until the keyring answers: the read is another trip to the agent, and
// a chip still saying Locked beside an idle Unlock, after the passphrase was typed, reads as nothing happening.
const toggleLock = async (): Promise<void> => {
    locking.value = true;
    lockError.value = undefined;
    try {
        await (ready.value?.locked === true ? unlockNow() : port.lock());
    } catch (failure) {
        lockError.value = messageOr(failure, t(`app.error.act`));
    } finally {
        try {
            await state.load();
        } finally {
            locking.value = false;
        }
    }
};
const unlocking = computed(() => locking.value && ready.value?.locked === true);

/* STARTING OVER, for a lost recovery key: offered while locked, where the port can. What is in the vault is set aside,
   never deleted, and the first run follows for a new key. */
const canReset = computed(() => port.reset !== undefined && ready.value?.locked === true && platform.value !== `intentic-os`);
const confirmReset = ref(false);
const resetting = ref(false);
const resetSays = computed(() => (items.value.length === 0 ? t(`app.reset.saysEmpty`) : t(`app.reset.says`, { count: items.value.length }, items.value.length)));
const startOver = async (): Promise<void> => {
    resetting.value = true;
    try {
        await port.reset?.();
    } catch (failure) {
        lockError.value = messageOr(failure, t(`app.error.act`));
    } finally {
        confirmReset.value = false;
        resetting.value = false;
        await state.load();
    }
};

/* FIRST RUN: shown while the vault is not set up, and kept through its later steps after it is, with the status it began
   from: once the vault is on, the status reads ready, and the recovery key's words still turn on whether this computer
   offered Windows Hello. Without it, the recovery step on Linux said "Windows Hello is reset" (2026-12-04, Ubuntu 24.04). */
const firstRun = ref(false);
const firstStatus = shallowRef<Extract<VaultStatus, { kind: `not-set-up` }> | undefined>(undefined);
watch(
    status,
    (next) => {
        if (next?.kind === `not-set-up`) {
            firstRun.value = true;
            firstStatus.value = next;
        }
    },
    { immediate: true },
);
// The computer's system, which Settings and a "Works on" hint word themselves for (port.ts VaultPlatform).
const platform = computed(() => ready.value?.platform ?? firstStatus.value?.platform);
const finishFirstRun = async (): Promise<void> => {
    firstRun.value = false;
    await state.load();
};

/* WINDOWS HELLO, for a vault set up without it: it asks for the recovery key at every yes until Hello is on. Offered
   in a strip until it is, or until "Not now" for this visit. A keyring behind the agent may be what fails it (1.436.0
   could not read the key Windows made, 2026-12-05): its refusal then points at the update, offered in Settings. */
const helloLater = ref(false);
const addingHello = ref(false);
const helloUpdate = ref<string | undefined>(undefined);
const offerHello = computed(() => port.addHello !== undefined && ready.value?.helloAddable === true && !helloLater.value);
const turnOnHello = async (): Promise<void> => {
    addingHello.value = true;
    lockError.value = undefined;
    helloUpdate.value = undefined;
    try {
        await port.addHello?.();
    } catch (failure) {
        lockError.value = messageOr(failure, t(`app.error.act`));
        helloUpdate.value = ready.value?.keyringUpdate?.available;
    } finally {
        addingHello.value = false;
        await state.load();
    }
};

// The one-time question, for a vault set up before it was asked, or set up elsewhere.
const askRemember = computed(() => ready.value !== undefined && !ready.value.rememberAsked && !firstRun.value);
const rememberAll = async (): Promise<void> => {
    try {
        const sources = await port.sources();
        await port.updateSettings({ remember: Object.fromEntries(sources.filter((source) => source.available).map((source) => [source.source, true])) });
        for (const source of sources.filter((candidate) => candidate.available && !candidate.ready)) {
            await port.setUpSource(source.source);
        }
    } catch (failure) {
        lockError.value = messageOr(failure, t(`app.error.act`));
    } finally {
        await state.load();
    }
};

/* THE BROWSERS HERE, read when the vault is ready and again whenever its count of passwords moves (an import, a capture):
   Attention offers to bring in what one holds that Passwords lacks, until hidden, and again once a browser holds more
   than when it was hidden. Hidden on this computer's webview, not in the vault. A browser's export brought in, from
   whichever view, is read in at once. */
const stores = shallowRef<readonly PasswordStore[]>([]);
const hidden = shallowRef<HiddenOffers>(readHiddenOffers());
const readStores = async (): Promise<void> => {
    if (port.stores === undefined || ready.value === undefined) {
        return;
    }
    try {
        stores.value = await port.stores();
    } catch {
        // browsers that cannot be counted are simply not offered
        stores.value = [];
    }
};
watch(() => [ready.value !== undefined, items.value.length] as const, () => void readStores(), { immediate: true });
watch(
    () => bringInRun.value?.stage.kind,
    (kind) => {
        if (kind === `done`) {
            void state.load();
        }
    },
);
const offerBringIn = computed(() => port.bringIn !== undefined && storesToBringIn(stores.value, items.value, hidden.value).length > 0);
const hideBringIn = (): void => {
    hidden.value = hideOffers(stores.value, items.value, hidden.value);
    keepHiddenOffers(hidden.value);
    pick(`all`);
};

// The compact index a narrow window shows above the body, in place of the rail.
const compactOptions = computed(() => [
    { label: t(`app.index.all`), value: `all` },
    { label: t(`app.index.site`), value: `site` },
    ...(counts.value.category.app > 0 ? [{ label: t(`app.index.app`), value: `app` }] : []),
    ...(counts.value.category.terminal > 0 ? [{ label: t(`app.index.terminal`), value: `terminal` }] : []),
    { label: t(`app.index.fresh`), value: `fresh`, badge: counts.value.fresh },
    { label: t(`app.index.requests`), value: `requests`, badge: counts.value.requests, tone: `info` as const },
    ...(removedCount.value > 0 ? [{ label: t(`app.index.removed`), value: `removed`, badge: removedCount.value }] : []),
    ...(offerBringIn.value ? [{ label: t(`app.bringIn.title`), value: `bring-in` }] : []),
]);

const emptyText = computed(() => {
    if (query.value !== ``) {
        return t(`app.list.emptySearch`, { query: query.value });
    }
    return items.value.length === 0 ? t(`app.list.emptyAll`) : t(`app.list.empty`);
});

// A password opened from outside (a deep link, a toast's View) is scrolled to once the list has it.
watch(item, async (found) => {
    if (found !== undefined && narrow.value) {
        await nextTick();
        detailOpen.value = true;
    }
});
</script>

<template>
    <div class="relative flex h-full min-h-0 flex-col" @keydown="onKey">
        <p v-if="status === undefined && state.readError.value === undefined" class="m-auto text-sm text-muted" role="status">{{ t(`app.loading`) }}</p>

        <!-- The unavailable state's own way out, when the port offers one: the fix with its stages, then a fresh read. -->
        <UnavailablePanel
            v-else-if="status === undefined || status.kind === `unavailable`"
            :reason="(status?.kind === `unavailable` ? status.reason : state.readError.value) ?? ``"
            :fix="status?.kind === `unavailable` ? status.fix : undefined"
            :recheck="state.load"
            @retry="state.load()"
        />

        <FirstRun
            v-else-if="firstRun || status.kind === `not-set-up`"
            :port="port"
            :status="status.kind === `not-set-up` ? status : firstStatus"
            @done="finishFirstRun()"
        />

        <SplitView v-else :title="t(`app.title`)" width="full">
            <template #actions>
                <div class="flex flex-wrap items-center gap-2">
                    <SearchBar
                        ref="search"
                        v-model="query"
                        variant="field"
                        clearable
                        shortcut="/"
                        class="w-64 max-w-full"
                        :placeholder="t(`app.search`)"
                        :aria-label="t(`app.search`)"
                    />
                    <span
                        v-if="lockChip"
                        class="flex items-center gap-1.5 rounded-full border border-line-subtle px-2.5 py-1 text-2xs"
                        :class="unlocking ? `text-info` : ready?.locked ? `text-muted` : `text-success`"
                        role="status"
                    >
                        <Icon :name="unlocking ? `spinner` : ready?.locked ? `lock` : `unlock`" :spin="unlocking" />{{ unlocking ? t(`app.lock.unlocking`) : lockChip }}
                    </span>
                    <button
                        v-if="ready && !comfort"
                        type="button"
                        :class="ui.textButton({ tone: `quiet` })"
                        :disabled="locking"
                        :title="ready.locked ? undefined : lockCost"
                        @click="toggleLock()"
                    >
                        <Icon v-if="locking" name="spinner" spin />{{ ready.locked ? t(`app.lock.unlock`) : t(`app.lock.lockNow`) }}
                    </button>
                    <!-- Adding one is a labelled, filled button, as every list in the app adds; settings stays an icon. -->
                    <Button size="small" tier="boring" :label="t(`app.new`)" @click="creating = true">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `lg`, on: onSettings })"
                        :aria-label="t(`app.settingsAction`)"
                        :aria-pressed="onSettings"
                        :title="t(`app.settingsAction`)"
                        @click="pick(onSettings ? `all` : SETTINGS)"
                    >
                        <Icon name="cog" />
                    </button>
                </div>
            </template>

            <template #strips>
                <Notice v-if="lockError" tone="danger" size="sm" @dismiss="lockError = helloUpdate = undefined">
                    {{ lockError }}<template v-if="helloUpdate"> {{ t(`app.hello.tryUpdate`, { available: helloUpdate }) }}</template>
                    <template v-if="helloUpdate" #actions>
                        <Button tier="accent" size="small" :label="t(`app.hello.openSettings`)" @click="pick(SETTINGS)" />
                    </template>
                </Notice>
                <Notice v-if="state.readError.value" tone="danger" size="sm">{{ state.readError.value }}</Notice>
                <Notice v-if="offerHello" tone="info" size="sm" @dismiss="helloLater = true">
                    {{ t(`app.hello.strip`) }}
                    <template #actions>
                        <Button tier="accent" size="small" :label="t(`app.hello.turnOn`)" :loading="addingHello" @click="turnOnHello()" />
                    </template>
                </Notice>
                <Notice v-if="askRemember" tone="info" size="sm">
                    {{ t(`app.remember.strip`) }}
                    <template #actions><Button tier="accent" size="small" :label="t(`app.remember.turnOn`)" @click="rememberAll()" /></template>
                </Notice>
                <p v-if="ready?.locked" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    {{ t(`app.lock.lockedNote`) }}
                    <button v-if="canReset" type="button" :class="ui.textButton({ tone: `quiet` })" @click="confirmReset = true">{{ t(`app.reset.lost`) }}</button>
                </p>
            </template>

            <template #compact>
                <SegmentedControl :model-value="current" :options="compactOptions" wrap :aria-label="t(`app.index.label`)" @update:model-value="pick" />
            </template>

            <template #rail>
                <PasswordIndex :counts="counts" :sandboxes="knownSandboxes" :current="current" :removed="removedCount" :bring-in="offerBringIn" @pick="pick" />
            </template>

            <template #detail>
                <SettingsView
                    v-if="onSettings && ready"
                    :port="port"
                    :unlock="ready.unlock"
                    :platform="platform"
                    :hello-addable="ready.helloAddable === true"
                    :master-password="ready.masterPassword"
                    :keyring-update="ready.keyringUpdate"
                    @changed="state.load()"
                    @close="pick(`all`)"
                />
                <RemovedView v-else-if="onRemoved" :port="port" :now="now" :count="removedCount" @changed="state.load()" />
                <BringInView v-else-if="onBringIn" :port="port" :stores="stores" @changed="state.load()" @hide="hideBringIn()" />
                <RequestsView v-else-if="onRequests" :requests="requests" :items="items" :port="port" :now="now" @answered="state.load()" />
                <!-- Nothing kept yet: they come by themselves, or all at once from where they are now. -->
                <div v-else-if="items.length === 0 && query === `` && current === `all`" class="m-auto flex max-w-md flex-col items-center gap-4 px-6 text-center">
                    <Icon name="key" class="text-4xl text-subtle" />
                    <p class="text-balance text-sm text-muted">{{ t(`app.list.emptyAll`) }}</p>
                    <Button tier="accent" size="small" :label="t(`app.settings.import`)" @click="pick(SETTINGS)">
                        <template #icon><Icon name="upload" /></template>
                    </Button>
                </div>
                <div v-else ref="body" class="relative flex min-h-0 flex-1 gap-6">
                    <div v-if="showList" class="flex min-h-0 flex-col" :class="narrow ? `flex-1` : `w-80 shrink-0`">
                        <PasswordList :items="visible" :selected="selected" :recent="recent" :empty="emptyText" @select="select" @open="open" @review="pick(`fresh`)" />
                    </div>
                    <template v-if="showDetail && (!narrow || item)">
                        <PasswordDetail
                            v-if="item"
                            class="min-w-0"
                            :item="item"
                            :port="port"
                            :sandboxes="knownSandboxes"
                            :now="now"
                            :alone="narrow"
                            :undoable="undoable"
                            :platform="platform"
                            @back="detailOpen = false"
                            @changed="state.load()"
                            @removed="removedOne"
                        />
                        <p v-else class="m-auto text-sm text-subtle">{{ t(`app.list.nothingSelected`) }}</p>
                    </template>
                </div>
            </template>
        </SplitView>

        <Modal v-model:open="creating" size="md" :header="t(`app.edit.newTitle`)" :description="t(`app.edit.newDescription`)">
            <PasswordEditor v-if="creating" :port="port" :platform="platform" @saved="saved" @cancel="creating = false" />
        </Modal>

        <ConfirmDialog
            :open="confirmReset"
            :header="t(`app.reset.ask`)"
            :description="`${resetSays} ${t(`app.reset.then`)}`"
            :confirm-label="t(`app.reset.confirm`)"
            :loading="resetting"
            @cancel="confirmReset = false"
            @confirm="startOver()"
        />

        <ToastStack :toasts="toasts" :port="port" @dismiss="state.dismissToast" @view="view" @undone="state.load()" />
    </div>
</template>
