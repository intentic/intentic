<script setup lang="ts">
import { BrandMark, SearchBar, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { BrowserAccount } from "../../extensions/useBrowserAccounts";
import type { RoleDraft } from "./RoleForm.vue";

// A role's Speaks as tab: the one line a new chat is matched on, and the accounts it acts through. The draft is the
// parent's, mutated in place (RoleForm.vue).

const t = useT();

const { draft, accounts, connected } = defineProps<{
    draft: RoleDraft;
    /** Logged-in browser profiles, one per account, so a twice-connected site appears twice. */
    accounts: readonly BrowserAccount[];
    /** Which of those are signed in far enough to act. */
    connected: readonly string[];
}>();

// What a chip adds beyond the account's own id: the site only when the id doesn't already say it (avoids "reddit" over
// "Reddit"), and "not signed in" always, since that's never redundant.
const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, ``);
const namesSite = (id: string, account: BrowserAccount): boolean =>
    compact(id) === compact(account.platform) || compact(id) === compact(account.site);
const detailOf = (account: BrowserAccount): string | undefined => {
    const id = compact(account.id);
    const saysSite = compact(account.site).startsWith(id) || id.startsWith(compact(account.platform));
    const parts = [...(saysSite ? [] : [account.site]), ...(connected.includes(account.id) ? [] : [t(`sandbox.roleForm.accountNotSignedIn`)])];
    return parts.length === 0 ? undefined : parts.join(` · `);
};

const picked = (id: string): boolean => draft.capabilities.includes(id);
const toggleAccount = (id: string): void => {
    const at = draft.capabilities.indexOf(id);
    if (at === -1) {
        draft.capabilities.push(id);
    } else {
        draft.capabilities.splice(at, 1);
    }
};

// Folded away until opened, so a sandbox with many signed-in accounts doesn't push the rest of the form down. What
// stays visible is the answer (the accounts this role already speaks through), not the full list.
const open = ref(false);
const filter = ref(``);

// Keeps every id the role names, even one with no matching account, so the summary can't quietly drop what the role
// reaches.
const pickedMarks = computed(() => draft.capabilities.map((id) => ({ id, account: accounts.find((entry) => entry.id === id) })));

// Filter only matters once the list outgrows a glance; matches against both id and site.
const query = computed(() => filter.value.trim().toLowerCase());
const shown = computed(() =>
    query.value === ``
        ? accounts
        : accounts.filter((account) => account.id.toLowerCase().includes(query.value) || account.site.toLowerCase().includes(query.value)),
);
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- The role's own line, shown first since it's the role saying who it is; also the sentence a new chat is matched on. -->
        <div class="ui-field">
            <label class="ui-field-label" for="role-brief">{{ t(`sandbox.roleForm.what`) }}</label>
            <input
                id="role-brief"
                v-model="draft.brief"
                :class="ui.input('max-w-xl')"
                maxlength="200"
                :placeholder="t(`sandbox.roleForm.backendWorkOnApi`)"
            />
            <span class="text-xs text-subtle">{{ t(`sandbox.roleForm.oneLineNewChat`) }}</span>
        </div>

        <div class="ui-field">
            <span class="ui-field-label">{{ t(`sandbox.roleForm.speaksThrough`) }}</span>
            <!-- Stated as a fact about the sandbox, not something missing: a role with no accounts is finished, not half-made. -->
            <p v-if="accounts.length === 0" class="text-xs text-subtle">{{ t(`sandbox.roleForm.noAccountsConnectedIn`) }}</p>
            <template v-else>
                <!-- Picked accounts are removable chips; choosing happens in the adjacent control. -->
                <div class="flex flex-wrap items-center gap-1.5">
                    <span
                        v-for="mark in pickedMarks"
                        :key="mark.id"
                        :class="ui.chip({ on: true, lead: true, trail: true }, `group hover:border-danger`)"
                    >
                        <BrandMark
                            :size="16"
                            :name="mark.account?.site ?? mark.id"
                            :logo="mark.account?.logo"
                            :icon="mark.account?.icon ?? `globe`"
                            :idle="!connected.includes(mark.id)"
                        />
                        <span
                            v-if="mark.account === undefined || !namesSite(mark.id, mark.account)"
                            class="truncate font-medium text-content"
                            >{{ mark.id }}</span
                        >
                        <button
                            type="button"
                            :class="ui.iconButton({ size: `xs`, round: true })"
                            :aria-label="t(`sandbox.roleForm.stopSpeakingThrough`, { id: mark.id })"
                            @click="toggleAccount(mark.id)"
                        >
                            <Icon name="times" class="text-2xs group-hover:text-danger" />
                        </button>
                    </span>
                    <!-- A role that speaks nowhere is a fine role; the button is the whole state, nothing picked yet. -->
                    <button type="button" :class="ui.textButton({ tone: `quiet` })" :aria-expanded="open" @click="open = !open">
                        <!-- "Add another", not "Change": removing is the chip's own job, this control only adds. -->
                        <Icon :name="open ? `check` : `plus`" class="text-2xs" />
                        {{
                            open
                                ? t(`sandbox.roleForm.doneChoosing`)
                                : pickedMarks.length === 0
                                  ? t(`sandbox.roleForm.chooseAccounts`)
                                  : t(`sandbox.roleForm.addAnother`)
                        }}
                    </button>
                </div>

                <!-- Capped and scrollable, not as tall as the account list, so a big sandbox doesn't dictate the form's height. -->
                <div v-if="open" class="mt-1 flex flex-col gap-2 rounded-lg border border-line bg-overlay/50 p-2">
                    <SearchBar
                        v-if="accounts.length > 6"
                        v-model="filter"
                        variant="field"
                        clearable
                        :aria-label="t(`chat.words.filterAccounts2`)"
                        :placeholder="t(`sandbox.roleForm.filterByNameSite`)"
                    />
                    <!-- Account toggles support multiple picks and show connection state. -->
                    <div class="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
                        <button
                            v-for="account in shown"
                            :key="account.id"
                            type="button"
                            :aria-pressed="picked(account.id)"
                            class="ui-row-select group flex items-center gap-2 rounded-lg border border-line py-1.5 pl-2 pr-2.5 text-left"
                            :class="{ 'ui-row-select-on': picked(account.id) }"
                            @click="toggleAccount(account.id)"
                        >
                            <!-- Brand marks retain site colour in both selection states. -->
                            <BrandMark
                                :size="20"
                                :name="account.site"
                                :logo="account.logo"
                                :icon="account.icon"
                                :idle="!connected.includes(account.id)"
                            />
                            <!-- Name and detail share one size, told apart by tone rather than a second smaller size. -->
                            <span class="flex min-w-0 items-baseline gap-1.5 text-xs">
                                <span class="truncate font-medium text-muted" data-select-title>
                                    {{ account.id }}
                                </span>
                                <span v-if="detailOf(account) !== undefined" class="truncate text-subtle">{{ detailOf(account) }}</span>
                            </span>
                            <Icon v-if="picked(account.id)" name="check" class="ml-0.5 shrink-0 text-xs text-link" />
                        </button>
                        <span v-if="shown.length === 0" class="px-1 py-1 text-xs text-subtle">{{
                            t(`sandbox.roleForm.noAccountMatches`, { trim: filter.trim() })
                        }}</span>
                    </div>
                </div>
            </template>
        </div>
    </div>
</template>
