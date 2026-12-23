<!-- SANDBOX BROWSER ON YOUR SCREEN: the sites the owner lets this sandbox's agents use in the browser it shows there
     (`on-screen`), which keeps whatever they sign into there. Nothing until a site is added; then an agent's browser_connect
     sees only the owner's tabs on those sites and the blank tabs it opens, and each page it holds wears a marker. One
     switch pauses all of it and keeps the list. The owner's alone, so drawn for the owner only, and only
     once there is such a browser (AccessAllowed.vue). Never called "your browser": that is the owner's Chrome. -->
<script setup lang="ts">
import { Await, Button, Notice, Row, RowGroup, RowNote, SkeletonRows, ToggleSwitch, ui } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import ScreenBrowserExplainer from "./ScreenBrowserExplainer.vue";
import { type SiteProblem, siteToAdd, useScreenBrowserAccess } from "./useScreenBrowserAccess";

const t = useT();
const { access, loaded, busy, notice, change } = useScreenBrowserAccess(true);

const sites = computed(() => access.value?.sites ?? []);
const paused = computed(() => access.value?.paused === true);
const ready = computed(() => access.value !== undefined);

// The field opens as the row's place at the top of the list; a typed site is read as the daemon will read it, so a
// value that names no host is refused here, before anything is sent.
const adding = ref(false);
const typed = ref(``);
const problem = ref<SiteProblem>();
const problemText = computed(() => {
    const said = problem.value;
    if (said === undefined) {
        return undefined;
    }
    return said.kind === `notASite`
        ? t(`sandbox.screenBrowser.notASite`, { value: said.value })
        : t(`sandbox.screenBrowser.already`, { site: said.site });
});

const open = (): void => {
    typed.value = ``;
    problem.value = undefined;
    adding.value = true;
};

const add = async (): Promise<void> => {
    if (access.value === undefined || typed.value.trim() === ``) {
        return;
    }
    const next = siteToAdd(access.value, typed.value);
    if (`kind` in next) {
        problem.value = next;
        return;
    }
    if (await change({ kind: `add`, site: next.site }, t(`sandbox.screenBrowser.couldNotSave`))) {
        adding.value = false;
        typed.value = ``;
    }
};

const remove = (site: string): Promise<boolean> => change({ kind: `remove`, site }, t(`sandbox.screenBrowser.couldNotSave`));
const setPaused = (value: boolean): Promise<boolean> => change({ kind: `pause`, paused: value }, t(`sandbox.screenBrowser.couldNotSave`));
</script>

<template>
    <RowGroup :label="t(`sandbox.screenBrowser.title`)" data-screen-browser>
        <template #info>
            <ScreenBrowserExplainer />
        </template>
        <template #actions>
            <Button v-if="!adding" :label="t(`sandbox.screenBrowser.add`)" size="small" tier="boring" :disabled="!ready" @click="open">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <RowNote v-if="adding" variant="block">
            <form class="flex flex-col gap-1.5" @submit.prevent="add">
                <span class="flex flex-wrap items-center gap-2">
                    <input
                        v-model="typed"
                        type="text"
                        autocomplete="off"
                        autofocus
                        spellcheck="false"
                        placeholder="github.com"
                        maxlength="253"
                        :aria-label="t(`sandbox.screenBrowser.field`)"
                        :class="ui.input({ size: `sm` }, `min-w-48 flex-1 font-mono`)"
                        data-screen-browser-field
                        @input="problem = undefined"
                        @keydown.esc="adding = false"
                    />
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="busy" @click="adding = false" />
                    <Button
                        tier="accent"
                        type="submit"
                        size="small"
                        :label="t(`ui.action.add`)"
                        :loading="busy"
                        :disabled="busy || typed.trim() === ``"
                    />
                </span>
                <span v-if="problemText !== undefined" class="text-2xs text-danger" aria-live="polite">{{ problemText }}</span>
                <span v-else class="text-2xs text-subtle">{{ t(`sandbox.screenBrowser.fieldHint`) }}</span>
            </form>
        </RowNote>

        <Await :of="loaded" imprint="sandbox.access.screen-browser">
            <RowNote v-if="sites.length === 0 && !adding" variant="empty">{{ t(`sandbox.screenBrowser.empty`) }}</RowNote>

            <!-- The pause leads the sites it holds back, and only while there is something to hold back. -->
            <Row
                v-if="sites.length > 0 || paused"
                :title="t(`sandbox.screenBrowser.pause`)"
                :description="paused ? t(`sandbox.screenBrowser.pausedLine`) : t(`sandbox.screenBrowser.pauseLine`)"
                data-screen-browser-pause
            >
                <template #control>
                    <ToggleSwitch
                        :model-value="paused"
                        :disabled="busy"
                        :aria-label="t(`sandbox.screenBrowser.pause`)"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="setPaused"
                    />
                </template>
            </Row>
            <Row
                v-for="entry in sites"
                :key="entry.site"
                :description="t(`sandbox.screenBrowser.allowedAt`, { when: timeAgo(Date.parse(entry.addedAt), { days: true }) })"
                :data-screen-browser-site="entry.site"
            >
                <template #title>
                    <span class="break-all font-mono" :class="paused ? `text-muted` : ``">{{ entry.site }}</span>
                </template>
                <template #control>
                    <Button
                        :label="t(`ui.action.remove`)"
                        :aria-label="t(`sandbox.screenBrowser.remove`, { site: entry.site })"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="busy"
                        @click="remove(entry.site)"
                    />
                </template>
            </Row>
            <template #fallback><SkeletonRows :rows="1" :lead="false" description meta /></template>
        </Await>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
