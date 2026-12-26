<script setup lang="ts">
import type { ApiToken } from "@intentic/api-contract";
import { Await, Button, Code, ConfirmDialog, CopyButton, Notice, Row, RowGroup, RowNote, SkeletonRows, ui, useKeptForm } from "@intentic/ui";
import { formatDate, timeAgo } from "@intentic/ui/format";
import { computed, ref } from "vue";
import { apiClient } from "../../lib/useApi";
import { useMintedTokens } from "../../workbench/operations/useMintedTokens";
import { useT } from "@intentic/ui/i18n";
import FactsHint, { type HintFact, type HintStep } from "../../components/FactsHint.vue";

// ACCOUNT tokens: what acts for this person outside a browser. One scope exists — `provision`, which a sandbox holds
// on its Sandbox fleet capability so an agent in it can create sandboxes here. Shown once; the platform keeps only a
// digest.

const t = useT();

const { loaded, minted, minting, notice, mint, revoke } = useMintedTokens({
    list: async () => (await apiClient.token.list()).tokens,
    mint: async (label: string) => {
        const named = label.trim();
        const created = await apiClient.token.create({ label: named === `` ? `provision` : named, scope: `provision` });
        return { token: created.token, label: created.label };
    },
    revoke: async (tokenId) => (await apiClient.token.revoke({ tokenId })).tokens,
    // The account's, so a token minted from one sandbox's settings is still there from another's.
    key: `account/tokens/minted`,
});

const { words: label, clear: clearLabel } = useKeptForm(`account.token`, () => ``);

// A server's own status line ("Not Found", "Service Unavailable") is English and names nothing a reader can act on: in
// its place, what it means here. Any other detail is the platform's sentence and stays.
const STATUS_WORDS = new Map<string, () => string>([
    [`not found`, () => t(`settings.settingsTokens.unavailable`)],
    [`forbidden`, () => t(`settings.settingsTokens.notAllowed`)],
    [`unauthorized`, () => t(`settings.settingsTokens.notAllowed`)],
    [`internal server error`, () => t(`settings.settingsTokens.serverTrouble`)],
    [`bad gateway`, () => t(`settings.settingsTokens.serverTrouble`)],
    [`service unavailable`, () => t(`settings.settingsTokens.serverTrouble`)],
    [`gateway timeout`, () => t(`settings.settingsTokens.serverTrouble`)],
]);
const shownNotice = computed(() => {
    const raw = notice.value;
    const words = raw?.detail === undefined ? undefined : STATUS_WORDS.get(raw.detail.trim().toLowerCase());
    return raw === undefined || words === undefined ? raw : { ...raw, detail: words() };
});

const submit = async (): Promise<void> => {
    if (minting.value) {
        return;
    }
    await mint(label.value);
    if (minted.value !== undefined) {
        clearLabel();
    }
};

// A revoked token never comes back and its holder stops working at once, and Revoke stands where a thumb scrolls: the
// row's press asks, the dialog's revokes.
const asked = ref<ApiToken | undefined>();
const confirmRevoke = async (): Promise<void> => {
    const token = asked.value;
    asked.value = undefined;
    if (token !== undefined) {
        await revoke(token.id);
    }
};

const now = ref(Date.now());

// One sentence under the label rather than facts in the meta column, which does not shrink and would squeeze the row
// at a phone's width. "Never used" is the fact worth seeing: it is how a forgotten token is spotted.
const describe = (token: ApiToken): string =>
    [
        t(`settings.settingsTokens.minted`, { scope: token.scope, date: formatDate(Date.parse(token.createdAt)) }),
        token.lastUsedAt === undefined
            ? t(`settings.settingsTokens.neverUsed`)
            : t(`settings.settingsTokens.used`, { ago: timeAgo(Date.parse(token.lastUsedAt), { now: now.value, days: true }) }),
    ].join(` · `);

// What the owner does with it: paste it into the sandbox's own Sandbox fleet card. Not a curl line — nothing about
// this token is meant to be driven by hand.
const pasteSnippet = computed(() => t(`settings.settingsTokens.pastePath`));

// The (i) beside the group's name: a sandbox holding a token makes a sandbox only once you have said yes in chat, then
// the two facts that decide whether to mint one here at all.
const hintSteps = computed<readonly HintStep[]>(() => [
    { icon: `key`, label: t(`settings.settingsTokens.hint.holder`) },
    { icon: `comments`, label: t(`settings.settingsTokens.hint.youApprove`) },
    { icon: `box-plus`, label: t(`settings.settingsTokens.hint.newSandbox`), good: true },
]);
const hintFacts = computed<readonly HintFact[]>(() => [
    { icon: `boxes`, text: t(`settings.settingsTokens.hint.fleetCard`) },
    { icon: `copy`, text: t(`settings.settingsTokens.hint.byHand`) },
]);
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup :label="t(`shared.apiTokens`)">
            <!-- What a token is for is the (i)'s headline, with how it works and when to mint one here under it; the list
                 itself starts with the list. An empty one says what it is for, the one time that helps. -->
            <template #info>
                <FactsHint
                    :label="t(`settings.explainers.about`, { name: t(`shared.apiTokens`) })"
                    :title="t(`settings.settingsTokens.whatFor`)"
                    :lane="t(`settings.settingsTokens.hint.lane`)"
                    :steps="hintSteps"
                    :facts="hintFacts"
                />
            </template>
            <!-- The list as it last looked here while it is read; an emptied one is remembered as nothing. The mint form
                 below never waits on it, and a list that did not load is said in the notice there. -->
            <Await :of="loaded" imprint="settings.tokens" :label="t(`settings.settingsTokens.readingTokens`)">
                <template #default="{ data: tokens }">
                    <div v-if="tokens.length > 0" class="divide-y divide-line-subtle">
                        <Row v-for="token in tokens" :key="token.id" icon="key" :title="token.label" :description="describe(token)">
                            <template #control>
                                <Button :label="t(`ui.action.revoke`)" size="small" tier="quiet" tone="danger" @click="asked = token" />
                            </template>
                        </Row>
                    </div>
                    <RowNote v-else variant="empty">{{ t(`settings.settingsTokens.none`) }}</RowNote>
                </template>
                <template #fallback>
                    <div role="status" aria-busy="true" :aria-label="t(`settings.settingsTokens.readingTokens`)" class="divide-y divide-line-subtle">
                        <SkeletonRows :rows="2" description control />
                    </div>
                </template>
                <template #failed />
            </Await>

            <RowNote variant="block">
                <div class="flex flex-col gap-3">
                    <Notice v-if="shownNotice" :of="shownNotice" />
                    <form class="flex flex-wrap items-center gap-2" @submit.prevent="submit">
                        <input
                            v-model="label"
                            type="text"
                            autocomplete="off"
                            :placeholder="t(`settings.settingsTokens.labelEGStorefrontSandbox`)"
                            :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)"
                        />
                        <Button
                            tier="accent"
                            type="submit"
                            :label="t(`settings.settingsTokens.mintToken`)"
                            size="small"
                            :loading="minting"
                            :disabled="minting"
                            class="shrink-0"
                        >
                            <template #icon><Icon name="key" /></template>
                        </Button>
                    </form>

                    <div v-if="minted" class="flex flex-col gap-2 rounded-lg bg-canvas p-3">
                        <p class="text-2xs text-subtle">{{ t(`settings.settingsTokens.shownOnceCopyNow`) }}</p>
                        <div class="flex items-center gap-2">
                            <code class="min-w-0 flex-1 truncate font-mono text-xs text-content">{{ minted.token }}</code>
                            <CopyButton :text="minted.token" :label="t(`ui.action.copy`)" />
                        </div>
                        <Code :code="pasteSnippet" :label="t(`settings.settingsTokens.whereItGoes`)" :wrap="true" />
                    </div>
                </div>
            </RowNote>
        </RowGroup>
        <ConfirmDialog
            :open="asked !== undefined"
            :header="t(`settings.settingsTokens.revokeAsk`, { label: asked?.label ?? `` })"
            :description="t(`settings.settingsTokens.revokeMeans`)"
            :confirm-label="t(`ui.action.revoke`)"
            @confirm="confirmRevoke"
            @cancel="asked = undefined"
        />
    </div>
</template>
