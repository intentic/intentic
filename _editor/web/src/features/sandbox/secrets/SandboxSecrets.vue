<script setup lang="ts">
import { Await, BrandMark, Button, ui, type NoticeModel, NoticeStack, Row, RowGroup, RowNote, useKeptForm, useRemembered } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { SECRET_KEY_MAX, SECRET_KEY_RE } from "@intentic/sandbox-contract/schemas/secrets";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import SecretEntryRow from "../../capabilities/connect/secrets/SecretEntryRow.vue";
import SecretField from "../../../parts/capabilities/SecretField.vue";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSecretInventory } from "../../../models/capabilities/useSecrets";
import { useKeyrings } from "../../capabilities/connect/secrets/useKeyrings";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";
import SecretKeyrings from "./SecretKeyrings.vue";
import SecretsOutline from "./SecretsOutline.vue";
import SecretsToolbar from "./SecretsToolbar.vue";
import SecretWantRow from "./SecretWantRow.vue";
import { waitingWants } from "./secretWants";
import { useWants } from "./useWants";
import { isUnused, matchesSecret, type SecretRow, type SecretScope, secretRows } from "./secretRows";
import { attentionItems, groupOf, movableGroups, type SecretSection, secretSections } from "./groups/secretGroups";
import { useT } from "@intentic/ui/i18n";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The one place every credential in this sandbox is visible, built to be scanned past fifty rows. (2026-12-16) Listed by
// what each secret is for, the group the daemon files it under (groups/secretGroups.ts): a stack's names together, one
// API's tokens together whatever they are called, the computers' passwords together, and what nothing explains last.
// Where a value is stored is the row's own mark, no longer a section. A long group folds to its first rows; unfinished
// rows rise into one "Needs attention" group, where many of one group owing one thing are one line; the filter appears
// only once there's enough to search; nothing here reveals a value except the owner's own action.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is the list, what is owed, and each
// secret's own facts; Advanced adds when a secret asks first, for the page at once (the guardrails' "going somewhere
// new") and, on an open row, its own rules (SecretEntryRow.vue). Off for nearly everything by design, so out of the way.

const t = useT();
const detail = usePageDetail(`secrets`, () => t(`sandbox.sandboxNav.secrets`), [`secrets-new-host`]);
const { advanced, level } = detail;

// Below this many rows the list is its own overview; a display choice, kept out of the row model.
const FILTERABLE_FROM = 8;
// A long group folds to its first few rows behind a toggle, so every group's head is in view at once.
const FOLD_FROM = 6;
const VISIBLE_WHEN_FOLDED = 3;

const { inventory, loaded, refreshInventory } = useSecretInventory();
const { capabilities } = useCapabilities();
const { enabled: enabledExtensions } = useExtensions();

// Provider accounts are excluded here (they live on the Agent tab) so nothing downstream must filter them.
const rows = computed<SecretRow[]>(() =>
    secretRows(inventory.value, { capabilities: capabilities.value, extensions: enabledExtensions.value }).filter((row) => row.group !== `provider`),
);

const query = useRemembered(`secrets.query`, ``, `filter`);
const scope = useRemembered<SecretScope>(`secrets.scope`, `all`, `filter`, [`all`, `missing`, `unused`]);
// One row open at a time: the list must not grow unpredictably under the pointer while it is being scanned.
const opened = useRemembered<string | undefined>(`secrets.open`, undefined, `place`);
const toggleRow = (key: string, open: boolean): void => {
    opened.value = open ? key : undefined;
};

const filterable = computed(() => rows.value.length >= FILTERABLE_FROM);
const missingCount = computed(() => rows.value.filter((row) => row.entry.status === `missing`).length);
const unusedCount = computed(() => {
    const now = Date.now();
    return rows.value.filter((row) => isUnused(row, now)).length;
});
const filtering = computed(() => query.value.trim() !== `` || scope.value !== `all`);
const matches = computed<SecretRow[]>(() => {
    const needle = query.value.trim().toLowerCase();
    const now = Date.now();
    return rows.value.filter((row) => matchesSecret(row, needle, scope.value, now));
});

// Unfinished rows lifted out of their groups: the two reasons this tab gets opened in a hurry. Many of one group owing one
// thing are one line, opened in place.
const attention = computed(() => attentionItems(matches.value.filter((row) => row.attention)));
const openClusters = ref(new Set<string>());
const toggleCluster = (key: string): void => {
    const next = new Set(openClusters.value);
    if (!next.delete(key)) {
        next.add(key);
    }
    openClusters.value = next;
};
// What agents asked the owner's computers for by place and nobody has answered yet: a turn waits on each, so they lead
// "Needs attention". Answered in Passwords on the computer named; the "missing" scope keeps them, since each is a
// credential this sandbox does not have.
const { needs } = useWants();
const wants = computed(() => {
    const needle = query.value.trim().toLowerCase();
    return scope.value === `unused` ? [] : waitingWants(needs.value).filter((want) => needle === `` || want.haystack.includes(needle));
});

const sections = computed(() => secretSections(matches.value.filter((row) => !row.attention)));
// The keyrings themselves, beside the secrets they hold: not secrets, so a filter folds them away.
const { keyrings } = useKeyrings();
const COMPUTERS = `@computers`;
const keyringsAlone = computed(() => keyrings.value.length > 0 && !filtering.value && !sections.value.some((section) => section.key === COMPUTERS));

// Every group a row could move to, named as its section is, from the whole inventory rather than what a filter left.
const everySection = computed(() => secretSections(rows.value));
const moveTo = computed(() => movableGroups(everySection.value));
const labels = computed(() => new Map(everySection.value.map((section) => [section.key, section.label])));
const groupFor = (row: SecretRow) => {
    const current = groupOf(row.entry);
    return { label: labels.value.get(current.key) ?? ``, current, options: moveTo.value };
};

// Folded past the threshold above; filtering shows every match and hides the toggle.
const unfolded = ref(new Set<string>());
const folds = (section: SecretSection): boolean => !filtering.value && section.rows.length >= FOLD_FROM;
const shown = (section: SecretSection): readonly SecretRow[] =>
    folds(section) && !unfolded.value.has(section.key) ? section.rows.slice(0, VISIBLE_WHEN_FOLDED) : section.rows;
const toggleFold = (key: string): void => {
    const next = new Set(unfolded.value);
    if (!next.delete(key)) {
        next.add(key);
    }
    unfolded.value = next;
};

const clearFilters = (): void => {
    query.value = ``;
    scope.value = `all`;
};

// Distinguishes empty inventory from no filter matches; drawn only once the inventory has been read.
const emptyNote = computed<string | undefined>(() => {
    if (matches.value.length > 0 || wants.value.length > 0) {
        return undefined;
    }
    return rows.value.length === 0 ? t(`sandbox.sandboxSecrets.noCredentialsYet`) : t(`sandbox.sandboxSecrets.nothingMatchesFilter`);
});

// Add-a-secret (any env key the user wants available to the sandbox); collapsed until invoked, or opened on arrival by
// a link naming the key (`/sandbox/secrets?add=NAME`), which is how an agent's message points at the one to add.
const route = useRoute();
const linked = typeof route.query[`add`] === `string` ? route.query[`add`] : ``;
// Its name is kept while the reader is somewhere else; its value never is, so SecretField asks before it is left.
const { words: newKey, open: adding, clear: cancelAdd } = useKeptForm(`secrets.new`, () => ``);
if (SECRET_KEY_RE.test(linked)) {
    newKey.value = linked;
    adding.value = true;
}
const newKeyValid = computed(() => SECRET_KEY_RE.test(newKey.value) && newKey.value.length <= SECRET_KEY_MAX);
// A name already here would be overwritten by Save with no warning; said before the box can be used, not after.
const newKeyTaken = computed(() => newKeyValid.value && inventory.value.some((entry) => entry.key === newKey.value));
const newKeyProblem = computed<string | undefined>(() => {
    if (newKey.value.length === 0) {
        return undefined;
    }
    if (newKey.value.length > SECRET_KEY_MAX) {
        return t(`sandbox.sandboxSecrets.nameTooLong`, { max: SECRET_KEY_MAX, length: newKey.value.length });
    }
    if (!newKeyValid.value) {
        return t(`sandbox.sandboxSecrets.nameCharacters`);
    }
    return newKeyTaken.value ? t(`sandbox.sandboxSecrets.nameTaken`, { name: newKey.value }) : undefined;
});
// The add row opens from the page's own action bar: it clears any filter first, since a filter folds the row away.
const newKeyInput = useTemplateRef<HTMLInputElement>(`newKeyInput`);
const openAdd = async (): Promise<void> => {
    clearFilters();
    adding.value = true;
    await nextTick();
    newKeyInput.value?.focus();
};

// A value nobody has to find (a session key, a signing secret): the daemon makes and keeps it, and this page never
// holds it. Offered only for a new name, since a new value would break whatever reads the old one.
const generating = ref(false);
const generateError = ref<NoticeModel | undefined>(undefined);
const generateOne = async (): Promise<void> => {
    if (!newKeyValid.value || newKeyTaken.value) {
        return;
    }
    generating.value = true;
    generateError.value = undefined;
    try {
        await sandboxRpc.secrets.generate({ key: newKey.value });
        newKey.value = ``;
        refreshInventory();
    } catch (err) {
        generateError.value = noticeFrom(err, t(`sandbox.sandboxSecrets.couldNotGenerate`));
    } finally {
        generating.value = false;
    }
};

</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.secrets`)" />
        </div>
        <!-- Drawn ahead of the inventory, since none of it depends on what it says: the filter stands while it is read (its
             counts come with the answer) and folds away once a short list turns out to need none. -->
        <SecretsToolbar
            v-model:query="query"
            v-model:scope="scope"
            :filter="filterable || filtering || loaded.state === `waiting`"
            :counts="{ all: rows.length, missing: missingCount, unused: unusedCount }"
            :adding
            @add="openAdd"
        />

        <!-- Content waits for inventory, drawn meanwhile as the page last looked in this sandbox. -->
        <Await :of="loaded" imprint="sandbox.secrets" :label="t(`sandbox.sandboxSecrets.readingSandboxsSecrets`)">
            <!-- Until it has been seen once, the outline the wait for this page's code draws too (SecretsOutline.vue). -->
            <template #fallback><SecretsOutline :toolbar="false" /></template>

            <!-- One element, spaced as the column it sits in. -->
            <div class="flex flex-col gap-6">
                <!-- Shown only while something is owed: the rows themselves, not a count of them. -->
                <RowGroup v-if="attention.length > 0 || wants.length > 0" :label="t(`sandbox.words.needsAttention`)">
                    <SecretWantRow v-for="want in wants" :key="want.id" :want="want" />
                    <template v-for="item in attention" :key="`row` in item ? item.row.entry.key : item.cluster.key">
                        <SecretEntryRow
                            v-if="`row` in item"
                            :row="item.row"
                            :group="groupFor(item.row)"
                            :expanded="opened === item.row.entry.key"
                            @update:expanded="(open) => toggleRow(item.row.entry.key, open)"
                        />
                        <template v-else>
                            <!-- Many of one group owing one thing: the group and the debt once, its rows a press away. -->
                            <Row interactive data-secret-cluster @click="toggleCluster(item.cluster.key)">
                                <template #lead="{ mark }">
                                    <BrandMark plain :size="mark" :name="item.cluster.label" :logo="item.cluster.rows[0]?.logo" :icon="item.cluster.rows[0]?.icon" />
                                </template>
                                <template #title>{{ item.cluster.label }}</template>
                                <template #description>
                                    <span class="truncate-hover block text-warning">{{
                                        t(`sandbox.sandboxSecrets.clusterNote`, { count: item.cluster.rows.length, note: item.cluster.note })
                                    }}</span>
                                </template>
                                <template #chevron>
                                    <Icon :name="openClusters.has(item.cluster.key) ? `chevron-up` : `chevron-down`" class="text-2xs text-subtle" />
                                </template>
                            </Row>
                            <template v-if="openClusters.has(item.cluster.key)">
                                <SecretEntryRow
                                    v-for="row in item.cluster.rows"
                                    :key="row.entry.key"
                                    :row="row"
                                    :group="groupFor(row)"
                                    :expanded="opened === row.entry.key"
                                    @update:expanded="(open) => toggleRow(row.entry.key, open)"
                                />
                            </template>
                        </template>
                    </template>
                </RowGroup>

                <!-- What a secret going off its "Goes to" list answers, for every row below at once (the guardrails'
                     `secrets.newHost`, the same row Guardrails lists), so a sandbox that should never stop over a secret is not
                     set up a row at a time; each row can still answer for itself. Out of the way while a filter looks for one. -->
                <RowGroup v-if="advanced && !filtering" :label="t(`sandbox.sandboxSecrets.newHost.group`)" data-setting="secrets-new-host">
                    <GuardrailRow use-case="secrets.newHost" :note="t(`sandbox.sandboxSecrets.newHost.note`)" />
                </RowGroup>

                <!-- A new secret is named here, above the groups: until it is stored the sandbox has not filed it anywhere. -->
                <RowGroup v-if="!filtering && adding" :label="t(`sandbox.sandboxSecrets.newSecret`)">
                    <RowNote variant="block">
                        <div class="@container/secret-form flex min-w-0 flex-col gap-2">
                            <div class="flex min-w-0 flex-col gap-2 @lg/secret-form:flex-row">
                                <input
                                    ref="newKeyInput"
                                    v-model="newKey"
                                    :placeholder="t(`sandbox.sandboxSecrets.keyName`)"
                                    :aria-label="t(`sandbox.sandboxSecrets.keyName`)"
                                    autocapitalize="off"
                                    spellcheck="false"
                                    :class="ui.input('min-w-0 w-full shrink-0 font-mono @lg/secret-form:w-44')"
                                />
                                <SecretField
                                    class="min-w-0 flex-1"
                                    :secret-key="newKey"
                                    :placeholder="newKey === `` ? t(`capabilities.secretEntryRow.value`) : undefined"
                                    :disabled="!newKeyValid"
                                    no-hint
                                    @saved="newKey = ``"
                                />
                            </div>
                            <span v-if="newKeyProblem" :class="newKeyTaken ? `text-2xs text-subtle` : `text-2xs text-warning`">
                                {{ newKeyProblem }}
                            </span>
                            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <button
                                    v-if="newKeyValid && !newKeyTaken"
                                    type="button"
                                    :class="ui.textButton({ size: `xs` })"
                                    :disabled="generating"
                                    v-tooltip.top="{
                                        title: t(`sandbox.sandboxSecrets.neverShown`),
                                        note: t(`sandbox.sandboxSecrets.sessionOrSigningKeys`),
                                    }"
                                    @click="generateOne"
                                >
                                    {{ t(`sandbox.sandboxSecrets.generateRandom`) }}
                                </button>
                                <button type="button" :class="ui.textButton({ tone: `subtle`, size: `xs` })" @click="cancelAdd">
                                    {{ t(`ui.action.cancel`) }}
                                </button>
                            </div>
                            <NoticeStack :of="[generateError]" />
                        </div>
                    </RowNote>
                </RowGroup>

                <!-- One group per thing the secrets are for: named ones by name, then computers, accounts, connections, the rest. -->
                <template v-for="section in sections" :key="section.key">
                    <RowGroup :label="section.label" :data-secret-group="section.key">
                        <template v-if="section.mono" #label>
                            <span class="font-mono">{{ section.label }}</span>
                        </template>
                        <SecretEntryRow
                            v-for="row in shown(section)"
                            :key="row.entry.key"
                            :row="row"
                            :group="groupFor(row)"
                            :expanded="opened === row.entry.key"
                            @update:expanded="(open) => toggleRow(row.entry.key, open)"
                        />
                        <Row v-if="folds(section)" interactive @click="toggleFold(section.key)">
                            <template #title>
                                <span class="flex items-center gap-2 text-2xs font-medium text-link">
                                    <span class="flex w-[1.125rem] shrink-0 justify-center">
                                        <Icon :name="unfolded.has(section.key) ? 'chevron-up' : 'chevron-down'" class="text-2xs" />
                                    </span>
                                    {{
                                        unfolded.has(section.key)
                                            ? t(`ui.action.showLess`)
                                            : t(`sandbox.sandboxSecrets.showMore`, { count: section.rows.length - VISIBLE_WHEN_FOLDED })
                                    }}
                                </span>
                            </template>
                        </Row>
                    </RowGroup>
                    <!-- The keyrings themselves, beside the secrets the computers keep; their own Open in Passwords serves both. -->
                    <SecretKeyrings v-if="section.key === COMPUTERS && keyrings.length > 0 && !filtering" />
                </template>
                <SecretKeyrings v-if="keyringsAlone" />

                <div v-if="emptyNote !== undefined" :class="ui.emptyState(`flex flex-col items-center gap-2 py-6`)">
                    <span>{{ emptyNote }}</span>
                    <Button tier="boring" v-if="rows.length > 0" size="small" :label="t(`ui.action.clearFilter`)" @click="clearFilters" />
                </div>
            </div>
        </Await>
    </div>
</template>
