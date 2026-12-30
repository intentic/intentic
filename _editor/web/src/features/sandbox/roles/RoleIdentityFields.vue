<script setup lang="ts">
import { Button, Icon, loadChunk, Notice, type NoticeModel, RoleFace, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { NO_ACCOUNTS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { computed, defineAsyncComponent, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { type BrowserAccount, useBrowserAccounts } from "../../extensions/useBrowserAccounts";
import type { RoleDraft } from "./RoleForm.vue";
import RoleAccountPicker from "./speaks/RoleAccountPicker.vue";
import RoleAccountRow from "./speaks/RoleAccountRow.vue";
import RoleByVoice from "./speaks/RoleByVoice.vue";
import RoleSentence from "./speaks/RoleSentence.vue";
import { type AccountLine, choiceLines, spokenLines } from "./speaks/roleAccounts";

// A role's Speaks as tab: the one line a new chat is matched on, the name it is called by and the voice it answers in, and
// the accounts it acts through. The draft is the parent's, mutated in place (RoleForm.vue).

const t = useT();

const { draft, accounts, connected } = defineProps<{
    draft: RoleDraft;
    /** Logged-in browser profiles, one per account, so a twice-connected site appears twice. */
    accounts: readonly BrowserAccount[];
    /** Which of those are signed in far enough to act. */
    connected: readonly string[];
}>();

// The same read the page took `accounts` from: where it stands, the icons of sites with no brand, and its next reading.
const { loaded, iconsWhile, refresh } = useBrowserAccounts();
const reading = computed(() => loaded.value.state === `waiting` || loaded.value.state === `idle`);
const unread = computed((): NoticeModel | undefined => {
    const read = loaded.value;
    if (read.state !== `failed`) {
        return undefined;
    }
    const retry = read.retry;
    return {
        tone: `danger`,
        title: t(`sandbox.roleIdentity.couldntRead`),
        detail: read.error,
        ...(retry === undefined ? {} : { action: { label: t(`ui.action.tryAgain`), run: retry } }),
    };
});

const spoken = computed(() => spokenLines(draft.capabilities, accounts, connected, loaded.value.state === `ready`));

// A role that acts through dozens of accounts is still read from the top: the rest are one press away, and one that
// cannot act is never among them.
const SHOWN = 8;
const everyOne = ref(false);
const shown = computed(() => (everyOne.value ? spoken.value : spoken.value.filter((line, index) => index < SHOWN || line.trouble !== undefined)));

const picking = ref(false);
const add = ref<HTMLElement>();
// The button itself, so the panel closing hands the keyboard back to it.
const pick = (event: Event): void => {
    add.value = event.currentTarget as HTMLElement;
    picking.value = !picking.value;
};
const choices = computed(() => (picking.value ? choiceLines(accounts, connected) : []));
const toggle = (id: string): void => {
    const at = draft.capabilities.indexOf(id);
    if (at === -1) {
        draft.capabilities.push(id);
        // The one just picked is seen landing, not folded away.
        everyOne.value = true;
    } else {
        draft.capabilities.splice(at, 1);
    }
};

const unbranded = (line: AccountLine): boolean => line.account !== undefined && line.account.logo === undefined;
const icons = iconsWhile(computed(() => spoken.value.some(unbranded) || choices.value.some(unbranded)));

// Among the sites there are to sign in to, not on the list of what is connected already.
const connectAt = computed(() => here(page.capabilities(undefined, { query: { category: `communication` } })));

// Signed in from here: the account's own browser over the page, as its connection opens it, fetched on the first press.
const BrowserProfileDialog = defineAsyncComponent(() => loadChunk(() => import(`../../capabilities/connect/BrowserProfileDialog.vue`)));
const signingIn = ref<AccountLine>();
const signInOpen = ref(false);
const signIn = (line: AccountLine): void => {
    signingIn.value = line;
    signInOpen.value = true;
};
const signInMark = computed(() => ({
    name: signingIn.value?.account?.site ?? ``,
    logo: signingIn.value?.account?.logo,
    icon: `globe` as const,
    favicon: signingIn.value === undefined ? undefined : icons.value.get(signingIn.value.id),
}));
</script>

<template>
    <div class="flex flex-col gap-6">
        <RoleSentence v-model="draft.brief" />
        <RoleByVoice v-model:name="draft.wakeWord" v-model:voices="draft.voices" :role-id="draft.original" :label="draft.label" />

        <RowGroup :label="t(`sandbox.roleForm.speaksThrough`)">
            <template v-if="unread === undefined" #actions>
                <!-- With no account in the sandbox there is nothing to pick from, so the press is the one that connects one. -->
                <Button
                    v-if="!reading && accounts.length === 0"
                    :as="RouterLink"
                    :to="connectAt"
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.roleIdentity.connect`)"
                >
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <Button
                    v-else
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.roleIdentity.add`)"
                    :disabled="reading"
                    aria-haspopup="listbox"
                    :aria-expanded="picking"
                    @click="pick"
                >
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>

            <RoleAccountRow
                v-for="line in shown"
                :key="line.id"
                :line="line"
                :favicon="icons.get(line.id)"
                :reading="reading"
                @remove="toggle(line.id)"
                @sign-in="signIn(line)"
            />
            <RowNote v-if="shown.length < spoken.length" variant="action" icon="chevron-down" @click="everyOne = true">
                {{ t(`sandbox.roleIdentity.showAll`, { count: spoken.length }) }}
            </RowNote>
            <!-- A role that speaks nowhere is a finished role: it wears the No accounts role's own face and name, which the tiles above say too. -->
            <!-- allow(row-lines): what the role cannot do as the reader, in the place its accounts would stand -->
            <Row
                v-if="spoken.length === 0"
                lead="face"
                :title="t(`sandbox.builtInRoles.noAccounts`)"
                :description="t(`sandbox.roleIdentity.speaksNowhere`)"
                data-role-speaks-nowhere
            >
                <template #lead="{ mark }"><RoleFace :role="{ id: NO_ACCOUNTS_ROLE, label: t(`sandbox.builtInRoles.noAccounts`) }" :size="mark" /></template>
            </Row>
            <RowNote v-if="unread !== undefined" variant="block"><Notice :of="unread" /></RowNote>
        </RowGroup>

        <RoleAccountPicker
            v-model="picking"
            :anchor="add"
            :lines="choices"
            :picked="draft.capabilities"
            :icons="icons"
            :connect-at="connectAt"
            @toggle="toggle"
        />
        <BrowserProfileDialog
            v-if="signingIn !== undefined"
            v-model:visible="signInOpen"
            :capability="signingIn.id"
            :label="signingIn.name"
            :mark="signInMark"
            mode="login"
            @done="refresh()"
        />
    </div>
</template>
