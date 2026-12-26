<!-- Lists what a plugin registry repository publishes; picking a row fills the url, commit and path fields of the install form below it. -->
<script setup lang="ts">
import { isShaPinned, type RegistryEntry } from "@intentic/registry";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Marketplace } from "@intentic/sandbox-contract/schemas/marketplace";
import { BrandMark, Button, LeaveAsk, type NoticeModel, RowGroup, RowNote, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, ref } from "vue";
import { browseMarketplace } from "../../../models/capabilities/useCapabilities";
import { checksOk, checksProblem, checksTip } from "../../../models/sandbox/discoverListing";
import { useT } from "@intentic/ui/i18n";

const t = useT();

/** What this tile installs: the rows of any other kind are not its to offer. */
const props = defineProps<{ kind: CapabilityKind }>();

const emit = defineEmits<{
    /** A row's install coordinates, ready for the form. */
    pick: [answers: { name: string; url: string; ref: string; path: string; token: string }];
    /** Why the browse failed, on the page's own notice, or null to clear it before a fresh attempt. */
    notice: [notice: NoticeModel | null];
}>();

const url = ref(``);
const token = ref(``);
// Taken by a browse, a token has done what it was typed for.
const used = ref(``);
const market = ref<Marketplace | null>(null);
const browsing = ref(false);

const browse = async (): Promise<void> => {
    if (url.value.trim().length === 0 || browsing.value) {
        return;
    }
    browsing.value = true;
    used.value = token.value;
    emit(`notice`, null);
    market.value = null;
    try {
        market.value = await browseMarketplace(url.value.trim(), token.value.trim() || undefined);
    } catch (err) {
        emit(`notice`, noticeFrom(err, t(`capabilities.pluginRegistryBrowse.couldNotBrowse`)));
    } finally {
        browsing.value = false;
    }
};

// Only rows this tile can install: a registry serves plugins and extensions from one file, and the daemon refuses a
// mismatched kind.
const entries = computed<RegistryEntry[]>(() => market.value?.plugins.filter((entry) => entry.kind === props.kind) ?? []);

// Why a row can't be clicked, since a disabled row with no reason reads as broken. Blocked leads; the sha-pinned
// rule bites only extensions, since their code runs trusted in this browser.
const blockedReason = (entry: RegistryEntry): string | undefined => {
    if (entry.trust === `blocked`) {
        return entry.trustReason ?? t(`capabilities.pluginRegistryBrowse.blocked`);
    }
    if (entry.install === undefined) {
        return t(`capabilities.pluginRegistryBrowse.notInstallable`);
    }
    if (entry.kind === `extension` && !isShaPinned(entry.install)) {
        return t(`capabilities.pluginRegistryBrowse.noPinnedCommit`);
    }
    return undefined;
};

const pick = (entry: RegistryEntry): void => {
    const install = entry.install;
    if (install === undefined || blockedReason(entry) !== undefined) {
        return;
    }
    emit(`pick`, {
        name: entry.name.replaceAll(/[^a-zA-Z0-9_-]/g, `-`),
        url: install.url,
        ref: install.ref ?? ``,
        path: install.path ?? ``,
        // Code hosted inside a private registry repo needs the same token to clone.
        token: install.url === url.value.trim() ? token.value.trim() : ``,
    });
};
</script>

<template>
    <RowGroup :label="t(`capabilities.pluginRegistryBrowse.registryOptional`)">
        <RowNote variant="block">
            <div class="flex flex-col gap-2">
                <LeaveAsk :when="token !== `` && token !== used" @leave="token = ``" />
                <!-- Enter here, and Ctrl+Enter, is Browse's: this sits inside the install form, whose submit it would otherwise be. -->
                <div class="flex gap-2">
                    <input
                        v-model="url"
                        placeholder="https://github.com/owner/registry"
                        :class="ui.input('min-w-0 flex-1')"
                        @keydown.enter.prevent="browse()"
                    />
                    <input
                        v-model="token"
                        type="password"
                        autocomplete="off"
                        :placeholder="t(`shared.token`)"
                        :class="ui.input('w-28')"
                        @keydown.enter.prevent="browse()"
                    />
                    <Button
                        tier="accent"
                        :label="t(`ui.action.browse`)"
                        size="small"
                        :disabled="url.trim().length === 0 || browsing"
                        :loading="browsing"
                        @click="browse"
                    />
                </div>
                <div v-if="market" class="flex max-h-40 flex-col gap-0.5 overflow-auto">
                    <button
                        v-for="entry in entries"
                        :key="entry.name"
                        type="button"
                        class="ui-off flex items-center gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-left text-xs transition-colors enabled:hover:bg-overlay"
                        :disabled="blockedReason(entry) !== undefined"
                        @click="pick(entry)"
                    >
                        <!-- Registry's own mark (usually the extension's initials); a column of them is scannable without reading unfamiliar names. -->
                        <BrandMark :size="20" :name="entry.name" :art="entry.art" :logo="entry.logo" :icon="entry.icon" />
                        <!-- Verified is the only badge: the one state a human actually asserted, unlike the default "listed". -->
                        <Icon
                            v-if="entry.trust === 'verified'"
                            name="shield"
                            class="shrink-0 text-success"
                            v-tooltip.top="t(`capabilities.pluginRegistryBrowse.verified`)"
                        />
                        <span class="font-medium text-content">{{ entry.name }}</span>
                        <span v-if="entry.version" class="text-2xs text-subtle">{{ entry.version }}</span>
                        <!-- Evidence, not endorsement: the nightly scan re-checked this pinned commit and loaded it (or didn't); silent when there's no check at all. -->
                        <Icon
                            v-if="checksOk(entry)"
                            name="check"
                            class="shrink-0 text-success"
                            v-tooltip.top="{
                                title: t(`capabilities.pluginRegistryBrowse.nightlyScan`),
                                tone: `success`,
                                rows: [{ label: t(`capabilities.pluginRegistryBrowse.commit`), value: entry.checks?.sha.slice(0, 7) ?? `` }],
                            }"
                        />
                        <Icon
                            v-else-if="checksProblem(entry)"
                            name="exclamation-triangle"
                            class="shrink-0 text-warning"
                            v-tooltip.top="checksTip(entry)"
                        />
                        <span v-if="entry.stars !== undefined" class="inline-flex shrink-0 items-center gap-0.5 text-2xs text-subtle">
                            <Icon name="star" />{{ entry.stars }}
                        </span>
                        <span class="min-w-0 truncate text-2xs text-muted">{{ entry.description }}</span>
                        <span
                            v-if="blockedReason(entry)"
                            :class="['ml-auto shrink-0 text-2xs', entry.trust === 'blocked' ? 'text-danger' : 'text-subtle']"
                        >
                            {{ blockedReason(entry) }}
                        </span>
                    </button>
                </div>
                <p v-if="market && entries.length === 0" class="text-2xs text-subtle">
                    {{ t(`capabilities.pluginRegistryBrowse.registryListsNoPlugins`) }}
                </p>
            </div>
        </RowNote>
    </RowGroup>
</template>
