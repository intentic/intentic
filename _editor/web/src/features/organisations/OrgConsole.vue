<script setup lang="ts">
import type { OrgDetail } from "@intentic/api-contract";
import { Button, InfoHint, Notice, Row, RowGroup, RowNote, SkeletonRows, StatusBadge, ui, useKeptForm, useRemembered } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { localHost } from "../../app/environments/localHost";
import { useAccount } from "../../client/auth/useAccount";
import { page, toHome } from "../../lib/routes/links";
import { useOperation } from "../../workbench/operations/operations";
import OrgDetailPanel from "./OrgDetailPanel.vue";
import { createOrg, orgToShow, useOrgDetail, useOrgList } from "./orgConsole";
import DetailSwitch from "../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../parts/sandbox/pageDetail";

// Settings ▸ Organisation: the organisations this account is in, starting one
// where the platform allows it, and the one picked. Account-level, so it talks to the platform, never a daemon; what
// a policy does to a sandbox the daemon enforces, and the hub draws from the daemon's copy (useOrgPolicy.ts). The list
// and the picked organisation are reads, which a change written anywhere updates (orgConsole.ts); which one is picked,
// and the name being typed, are this page's own.

const t = useT();
const { local } = useAccount();

const list = useOrgList(!local);
const orgs = computed(() => list.data.value?.orgs ?? []);
const canCreate = computed(() => list.data.value?.canCreate === true);
const pickedId = useRemembered<string | undefined>(`organisation.open`, undefined, `place`);
// Read only while it is listed: one left since the reader was last here is nothing to read, and no failure either.
const shown = computed<string | undefined>((shows) => orgToShow(orgs.value, pickedId.value, shows));
const detail = useOrgDetail(shown);
// A departing admin's answer is null: their console closes along with the list's refresh.
const picked = computed(() => (detail.data.value === null ? undefined : detail.data.value));

// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is the organisations, and for the one
// picked how each section is held, its people and its sandboxes; Advanced adds the preset groups every sandbox is
// pinned to, whether only its own people may be given access, and the access profiles with their ceiling
// (OrgDetailPanel.vue). Offered once an organisation is open, the only time Advanced adds anything.
const pageDetail = usePageDetail(`organisation`, () => t(`settings.section.organisation`), [], { shown: () => !local && picked.value !== undefined });
const { level } = pageDetail;
const { words: name, clear: clearName } = useKeptForm(`account.organisation`, () => ``);

const creating = useOperation<OrgDetail>(`account/org/new`);
const busy = creating.busy;
// The read that failed, the list's before the picked organisation's.
const unread = computed(() => [list, detail].find((read) => read.error.value !== null));
const notice = computed(() => {
    const failed = unread.value?.error.value ?? undefined;
    return failed === undefined ? creating.failure.value : noticeFrom(failed, t(`organisations.console.couldntLoad`));
});

const open = (orgId: string): void => {
    pickedId.value = orgId;
};

const create = async (): Promise<void> => {
    const asked = name.value.trim();
    if (busy.value || asked.length < 2) {
        return;
    }
    const created = await createOrg(asked, t(`organisations.working.creating`, { name: asked }), t(`organisations.console.couldntCreate`));
    if (created !== undefined) {
        clearName();
        pickedId.value = created.id;
    }
};

// A desktop window on a folder of this computer has no platform of its own to ask (its stand-in answers the folder's
// session and sandbox and nothing else, _editor/desktop-app/local/platform.ts), and it knows only its own folder, where
// an organisation holds the account's sandboxes. So, as deleting the account does (SettingsData.vue), the console is
// the workspace's, and this window opens it there rather than failing a call nothing here can answer.
const handing = useOperation(`settings/organisation/workspace`);
const handingError = computed(() => handing.failure.value);
const openInWorkspace = async (): Promise<void> => {
    await handing.run({
        what: t(`organisations.console.openInWorkspace`),
        failed: t(`settings.settingsData.workspaceNotOpened`),
        // The workspace window opening is the answer.
        quiet: true,
        task: () => localHost().openWorkspace(toHome(undefined, page.account(`organisation`))),
    });
};

</script>

<template>
    <div v-if="local" class="flex flex-col gap-6">
        <RowGroup :label="t(`organisations.console.yours`)">
            <Row data-setting="organisation-workspace" icon="users" :title="t(`organisations.console.fromWorkspace`)">
                <template #control>
                    <Button :label="t(`organisations.console.openInWorkspace`)" tier="boring" size="small" :loading="handing.busy.value" @click="openInWorkspace">
                        <template #icon><Icon name="arrow-up-right" /></template>
                    </Button>
                </template>
                <template v-if="handingError" #below>
                    <Notice :of="handingError" />
                </template>
            </Row>
        </RowGroup>
    </div>
    <div v-else class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!pageDetail.hosted && pageDetail.offered.value" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`settings.section.organisation`)" />
        </div>
        <Notice v-if="notice" :of="notice" :retry="unread === undefined ? undefined : () => void unread?.refetch()" />
        <!-- Not before the list is read or waited for: its frame alone was a line across the page under the failure. -->
        <RowGroup v-if="list.data.value !== undefined || list.isLoading.value" :label="t(`organisations.console.yours`)">
            <!-- With the creation field already naming the next step, an empty list needs no second sentence of its own. -->
            <template v-if="list.isSuccess.value && orgs.length === 0 && canCreate" #info>
                <InfoHint :label="t(`settings.explainers.about`, { name: t(`organisations.console.yours`) })">
                    <p class="m-0 text-xs text-content">{{ t(`organisations.console.none`) }}</p>
                </InfoHint>
            </template>
            <Row
                v-for="org in orgs"
                :key="org.id"
                as="button"
                icon="users"
                :title="org.name"
                :description="t(`organisations.console.summary`, { role: t(`organisations.role.${org.role}`), count: org.sandboxCount }, org.sandboxCount)"
                :selected="picked?.id === org.id"
                @click="open(org.id)"
            >
                <template v-if="(org.waiting ?? 0) > 0" #meta>
                    <StatusBadge variant="info" :label="t(`organisations.console.waiting`, { count: org.waiting }, org.waiting ?? 0)" />
                </template>
            </Row>
            <SkeletonRows v-if="list.isLoading.value" :rows="1" description />
            <RowNote v-if="list.isSuccess.value && orgs.length === 0 && !canCreate" variant="empty">{{ t(`organisations.console.none`) }}</RowNote>
            <RowNote v-if="canCreate" variant="block">
                <form class="flex flex-wrap items-center gap-2" @submit.prevent="create">
                    <input
                        v-model="name"
                        type="text"
                        autocomplete="organization"
                        :placeholder="t(`organisations.console.namePlaceholder`)"
                        :aria-label="t(`organisations.console.namePlaceholder`)"
                        :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)"
                    />
                    <Button tier="accent" type="submit" :label="t(`organisations.console.create`)" size="small" :loading="busy" :disabled="busy || name.trim().length < 2" />
                </form>
            </RowNote>
        </RowGroup>
        <OrgDetailPanel v-if="picked" :key="picked.id" :org="picked" />
    </div>
</template>
