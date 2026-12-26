<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import { OFFICIAL_REGISTRY_URL } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { type AgentRunChoice, Await, Button, LeaveAsk, ResponsiveOverlay, ui, type NoticeModel, Section } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { startAgent } from "../../../models/fleet/agentActions";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { useRegistry } from "../../extensions/useRegistry";
import { useTier } from "../../../client/sandbox/useTier";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { reloadExtensions } from "../../../extension-host/useExtensionHost";
import { useOperations } from "../../../workbench/operations/operations";
import { auditBrief } from "../../../models/sandbox/extensionBrief";
import CatalogGrid from "../../../components/catalog/CatalogGrid.vue";
import ExtensionsBrowseOutline from "./ExtensionsBrowseOutline.vue";
import DiscoverCard from "./DiscoverCard.vue";
import DiscoverDetail from "./DiscoverDetail.vue";
import { type DiscoverListing, listingsToAdd, toListing } from "../../../models/sandbox/discoverListing";
import { OTHER, sectionsBy } from "../../extensions/extensionCategories";
import { INSTALLS, installOutcome, installsInFlight } from "./installsInFlight";
import { useT } from "@intentic/ui/i18n";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// Browse: what this sandbox could add, the other half of the Extensions section. Only what it does not have: one it has
// is on the Installed tab, where its switch, its settings and its updates are, and a link to its listing goes there.
// Drawn as the Connections catalog is, tiles in a grid under what each is for (the words Installed's built-in half uses),
// and a picked listing opened where the grid stood (DiscoverDetail), with the way back named after this list. Search and
// pills are the section's and passed in; a search answers with one flat list under Installed's. Shows no manifest, since
// the code hasn't been cloned yet; it states who vouched for it, what the scan found, and where it lives. Advanced adds
// which registry is read and how to be listed in it.

const t = useT();

const { query, trust, open } = defineProps<{
    /** The section's search text: matched against name, publisher, description and category. */
    query: string;
    /** The section's trust pills: "show me only what somebody has actually read". */
    trust: `all` | `verified`;
    /** The name (`publisher.name`) of the listing whose page is open in the grid's place. */
    open: string | undefined;
}>();
const emit = defineEmits<{
    /** The registry's read failing, raised so the section keeps one notice region above the instrument. */
    notice: [NoticeModel | undefined];
    /** How many the search found here, which the section adds to what Installed found before it says nothing matches;
     *  undefined until the registry has answered. */
    matched: [number | undefined];
    /** The trust pill left nothing and they pressed the way out. */
    clear: [];
    /** Show this installed extension (by its id, when the list has it) on the Installed tab, or that tab alone. */
    reveal: [id: string | undefined];
    /** Whether a listing's page stands where the grid was, so the section can put away the grid's own instrument. */
    detail: [open: boolean];
}>();

const advanced = usePageAdvanced();
const route = useRoute();
const router = useRouter();
const { canShip: canOperate } = useTier();
const { entries, registryName, url, token, isOfficial, isFetching, loaded, error, refetch, useRegistryAt, resetRegistry } = useRegistry();
const { extensions } = useExtensions();
const { add } = useCapabilities();
// Installs, one per listing, kept in the ledger (installsInFlight.ts). The open listing's page says how its own ended,
// turning into its receipt; the section's notice region says the rest (SandboxExtensions).
const installs = useOperations<void>(INSTALLS);

const listings = computed<readonly DiscoverListing[]>(() => entries.value.map((entry) => toListing(entry, extensions.value)));
// What a listing is installed as here, found by identity: a hand-installed copy may carry another id than the listing
// would derive.
const installedAs = (listing: DiscoverListing): ExtensionSummary | undefined =>
    extensions.value.find((extension) => extensionIdOf(extension.manifest) === listing.entry.name);

const toAdd = computed(() => listingsToAdd(listings.value));
const here = computed(() => listings.value.length - toAdd.value.length);
const needle = computed(() => query.trim().toLowerCase());
const matches = computed(() =>
    toAdd.value.filter(
        (listing) =>
            (trust === `all` || listing.entry.trust === `verified`) && (needle.value === `` || listing.search.includes(needle.value)),
    ),
);
// A search's answer is one list; the rest stands under what each is for, or bare in a registry that files nothing.
const sections = computed<readonly { readonly id: string; readonly label?: string; readonly entries: readonly DiscoverListing[] }[]>(() => {
    if (needle.value !== ``) {
        return matches.value.length === 0 ? [] : [{ id: `found`, label: t(`sandbox.extensionsBrowse.available`), entries: matches.value }];
    }
    const filed = sectionsBy(matches.value, (listing) => listing.entry.category);
    const [only] = filed;
    return filed.length === 1 && only?.id === OTHER ? [{ id: only.id, entries: only.entries }] : filed;
});
watch(
    () => (listings.value.length === 0 && isFetching.value ? undefined : matches.value.length),
    (count) => emit(`matched`, count),
    { immediate: true },
);

// A registry that fails to read may be a blip; retry is the one recovery this notice can offer.
watch(
    () => error.value,
    (failed) =>
        emit(
            `notice`,
            failed === undefined
                ? undefined
                : {
                      tone: `danger`,
                      title: t(`sandbox.extensionsBrowse.couldntReadRegistry`),
                      detail: failed,
                      action: { label: t(`ui.action.tryAgain`), run: refetch },
                  },
        ),
    { immediate: true },
);

// The open listing rides the URL as a query param (read by the section) beside the `view` tab, so a reload or a pasted
// link reopens the same page. Both opening and the way back push, as Capabilities' tiles do (capabilityRoute.ts), so the
// browser's Back retraces the reader's own steps. Opening names the tab too, since a search shows this list from
// Installed as well.
const opened = computed<DiscoverListing | undefined>(() => listings.value.find((listing) => listing.entry.name === open));
const openListing = (listing: DiscoverListing): void => {
    void router.push({ query: { ...route.query, view: `browse`, ext: listing.entry.name } });
};
const closeListing = (): void => {
    void router.push({ query: { ...route.query, ext: undefined } });
};
watch(
    () => opened.value !== undefined,
    (standing) => emit(`detail`, standing),
    { immediate: true },
);

// The open listing's install, running or ended: its failure and what it came to are its page's to say.
const openedRun = computed(() => (opened.value === undefined ? undefined : installs.at(opened.value.entry.name)));
const failure = computed(() => openedRun.value?.failure);
const outcome = computed(() =>
    openedRun.value?.state === `done` && opened.value !== undefined
        ? installOutcome(opened.value.entry.name, extensions.value)
        : undefined,
);
// Read on the page, it goes when the page does, rather than turning up again in the section's notice region.
const putAway = (name: string | undefined): void => {
    if (name !== undefined && installs.at(name)?.state !== `running`) {
        installs.dismiss(name);
    }
};
watch(
    () => open,
    (_, before) => putAway(before),
);
const revealOpened = (): void => {
    const listing = opened.value;
    putAway(listing?.entry.name);
    emit(`reveal`, listing === undefined ? undefined : installedAs(listing)?.id);
};

// Puts right an address this list has no page for, once the registry has actually listed something, not before, since an
// empty list would eat every deep link on arrival: a listing that is already here goes to its page on Installed (not one
// installed from this very page, which stays to be its receipt), and a name nobody lists goes to the list. Immediate,
// since a warm cache means nothing changes after mount for a lazy watch to catch.
watch(
    [() => open, () => opened.value?.state.kind, () => listings.value.length > 0],
    ([name, kind, read]) => {
        if (name === undefined || !read) {
            return;
        }
        if (opened.value === undefined) {
            void router.replace({ query: { ...route.query, ext: undefined } });
        } else if (kind === `installed` && openedRun.value === undefined) {
            void router.replace({ query: { ...route.query, view: `installed`, ext: installedAs(opened.value)?.id } });
        }
    },
    { immediate: true },
);

// The same install the capability form performs, not a shortcut: the listing already carries everything a person would
// type. Streams into a real terminal for the user to watch.
const addFromListing = async (listing: DiscoverListing, pointer: NonNullable<DiscoverListing["entry"]["install"]>): Promise<void> => {
    await add(
        {
            // Derived from the listing's own name. One already here never comes to be installed again, so a
            // hand-installed copy named otherwise is not duplicated.
            id: listing.entry.name.replace(/[^a-zA-Z0-9_-]/gu, `-`),
            kind: `extension`,
            config: {
                url: pointer.url,
                ...(pointer.ref !== undefined ? { ref: pointer.ref } : {}),
                ...(pointer.path !== undefined && pointer.path !== `` ? { path: pointer.path } : {}),
                // Code inside a private registry repo clones with the same token that read the registry.
                ...(token.value !== `` && pointer.url === url.value.trim() ? { token: token.value } : {}),
                // Where the daemon compares the pinned commit against for updates and advisories; a hand-typed
                // install records none and falls back to the official registry.
                ...(url.value.trim() !== `` ? { registry: url.value.trim() } : {}),
            },
        },
        (line) => {
            if (line[`kind`] === `terminal` && typeof line[`session`] === `string`) {
                useTerminalPanel().openFocused(line[`session`]);
            }
        },
    );
};

const install = async (listing: DiscoverListing): Promise<void> => {
    const pointer = listing.entry.install;
    const id = listing.entry.name;
    const name = listing.title;
    // One at a time per listing: the daemon takes one add per id anyway, and a second press would only queue a clone
    // of what is already arriving.
    if (pointer === undefined || listing.state.action === undefined || installsInFlight.value.has(id)) {
        return;
    }
    // A clone and an install out in the sandbox: minutes on a big extension, and the terminal it streams to is
    // somewhere else entirely, so the ledger marks the hub row it was started from while it runs.
    await installs.run(id, {
        what: t(`sandbox.extensionsBrowse.installing`, { name }),
        done: () => t(`sandbox.extensionsBrowse.installedName`, { name }),
        failed: t(`sandbox.extensionsBrowse.couldNotInstall`, { name }),
        task: async () => {
            // Refreshes the extension list on the way out, so the Installed tab already has it.
            await addFromListing(listing, pointer);
            // Installed but not yet running until the host reconciles; done here so it works without a page reload.
            await reloadExtensions();
        },
    });
};

// An ordinary, interruptible chat, since the reader is deciding right now.
const audit = (listing: DiscoverListing, run: AgentRunChoice | undefined): void => {
    const pointer = listing.entry.install;
    if (pointer?.ref !== undefined) {
        startAgent(auditBrief({ label: listing.entry.name, url: pointer.url, path: pointer.path ?? ``, ref: pointer.ref }), undefined, run);
    }
};

// The registry behind the list, changed where it is named: pressing its name opens the address and token beside it, so the
// grid below never moves down to make room for a form.
const changing = ref(false);
const sourceAnchor = ref<HTMLElement>();
const draftUrl = ref(``);
const draftToken = ref(``);
const openChange = (): void => {
    draftUrl.value = url.value;
    draftToken.value = token.value;
    changing.value = true;
};
const applyChange = (): void => {
    if (draftUrl.value.trim() === ``) {
        return;
    }
    useRegistryAt(draftUrl.value, draftToken.value);
    changing.value = false;
};
const backToOfficial = (): void => {
    resetRegistry();
    changing.value = false;
};

// What to say of an empty list, kept distinct from the error notice: a registry that failed to read has not 'listed no
// extensions'. A search that found nothing is the section's to say, over both lists. Only drawn once the registry has
// answered (<Await>).
const emptyNote = computed<string | undefined>(() => {
    if (error.value !== undefined || matches.value.length > 0 || needle.value !== ``) {
        return undefined;
    }
    if (listings.value.length === 0) {
        return isOfficial.value ? t(`sandbox.extensionsBrowse.nothingPublished`) : t(`sandbox.extensionsBrowse.registryListsNone`);
    }
    return toAdd.value.length === 0 ? t(`sandbox.extensionsBrowse.haveEverything`) : t(`sandbox.extensionsBrowse.nothingReviewed`);
});
// Which registry this is matters once it is not ours, or to whoever came to change it.
const showSource = computed(() => needle.value === `` && (advanced.value || !isOfficial.value));
</script>

<template>
    <!-- A picked listing takes the grid's place, as a picked tile does in Capabilities. Keyed by listing, so an
         acknowledgment given for one extension never carries over to the next. -->
    <DiscoverDetail
        v-if="opened"
        :key="opened.entry.name"
        :listing="opened"
        :can-install="canOperate"
        :installing="installsInFlight.has(opened.entry.name)"
        :failure="failure"
        :outcome="outcome"
        @install="install(opened)"
        @audit="(run) => audit(opened!, run)"
        @reveal="revealOpened"
        @back="closeListing"
    />
    <div v-else class="flex flex-col gap-6">
        <!-- Where the list came from, stated rather than asked for; changing it is one click, not a blocking field. -->
        <div v-if="showSource" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs">
            <span class="text-subtle">{{ t(`sandbox.words.source`) }}</span>
            <!-- The source's name is where it is changed: a hover wash says so, and the press opens its fields beside it. -->
            <button
                ref="sourceAnchor"
                type="button"
                class="-mx-1 cursor-pointer rounded px-1 font-medium text-content transition-colors hover:bg-content/5"
                aria-haspopup="dialog"
                :aria-expanded="changing"
                v-tooltip.bottom="t(`sandbox.extensionsBrowse.change`)"
                @click="openChange"
            >
                {{ isOfficial ? (registryName ?? t(`sandbox.extensionsBrowse.officialRegistry`)) : (registryName ?? url) }}
            </button>
            <span v-if="!isOfficial" class="truncate font-mono text-subtle">{{ url }}</span>
            <button v-if="!isOfficial" type="button" class="text-link hover:underline" @click="backToOfficial">
                {{ t(`sandbox.extensionsBrowse.backToOfficialOne`) }}
            </button>
        </div>

        <!-- Any git repository with a marketplace file can be a collapsed registry. -->
        <ResponsiveOverlay v-model="changing" :anchor="sourceAnchor" :header="t(`sandbox.words.source`)" panel-class="w-pop" padded>
            <form class="flex flex-col gap-3" @submit.prevent="applyChange">
                <LeaveAsk :when="draftToken !== `` && draftToken !== token" @leave="draftToken = token" />
                <p class="text-2xs text-muted">
                    {{ t(`sandbox.extensionsBrowse.anyGitRepositoryHolding`) }} <code class="ui-code">.claude-plugin/marketplace.json</code>
                    {{ t(`sandbox.extensionsBrowse.registryPointAtOwn`) }}
                </p>
                <input
                    v-model="draftUrl"
                    placeholder="https://github.com/owner/registry"
                    spellcheck="false"
                    :aria-label="t(`sandbox.words.source`)"
                    :class="ui.input(`w-full`)"
                />
                <input
                    v-model="draftToken"
                    type="password"
                    autocomplete="off"
                    :placeholder="t(`shared.token`)"
                    :aria-label="t(`shared.token`)"
                    :class="ui.input(`w-full`)"
                />
                <p class="text-2xs text-subtle">{{ t(`sandbox.extensionsBrowse.tokenOnlyNeededPrivate`) }}</p>
                <div class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="changing = false" />
                    <Button tier="accent" type="submit" :label="t(`ui.action.browse`)" size="small" :disabled="draftUrl.trim() === ``" />
                </div>
            </form>
        </ResponsiveOverlay>

        <!-- Registry loading, on arrival or after a change of registry, draws the listing as it last looked here; until it has
             been seen once, the tile grid's shape. A failed read says so in the section's notice region (`notice`). -->
        <Await :of="loaded" imprint="sandbox.extensions.browse" :label="t(`sandbox.extensionsBrowse.readingRegistry`)">
            <template #fallback><ExtensionsBrowseOutline /></template>
            <template #failed />
            <!-- The sections and the empty note as one box; only drawn with something in it, or its gap would open a hole. -->
            <div v-if="sections.length > 0 || emptyNote !== undefined || (here > 0 && needle === ``)" class="flex flex-col gap-6">
                <Section v-for="section in sections" :key="section.id" :label="section.label">
                    <CatalogGrid roomy>
                        <DiscoverCard
                            v-for="listing in section.entries"
                            :key="listing.entry.name"
                            :data-listing="listing.entry.name"
                            :listing="listing"
                            :installing="installsInFlight.has(listing.entry.name)"
                            @click="openListing(listing)"
                        />
                    </CatalogGrid>
                </Section>

                <div v-if="emptyNote !== undefined" :class="ui.emptyState(`flex flex-col items-center gap-2 py-8`)">
                    <span>{{ emptyNote }}</span>
                    <Button v-if="trust === `verified`" tier="boring" size="small" :label="t(`ui.action.clearFilter`)" @click="emit(`clear`)" />
                </div>

                <!-- Why a listing the reader knows of isn't here, and the way to it. -->
                <p v-if="here > 0 && needle === ``" class="flex flex-wrap items-center gap-x-1.5 text-2xs text-subtle">
                    {{ t(`sandbox.extensionsBrowse.alreadyHere`, { count: here }, here) }}
                    <button type="button" :class="ui.textButton({ size: `xs` })" @click="emit(`reveal`, undefined)">
                        {{ t(`sandbox.discoverDetail.showInInstalled`) }}
                    </button>
                </p>
            </div>
        </Await>

        <!-- How cheap publishing is (a repo topic, no account or queue), for whoever writes extensions. One paragraph, so
             narrow panes wrap naturally. -->
        <p v-if="advanced && needle === ``" class="text-2xs leading-relaxed text-muted">
            {{ t(`sandbox.extensionsBrowse.builtOnePut`) }} <code class="ui-code">intentic-extension</code>
            {{ t(`sandbox.extensionsBrowse.topicOnRepositoryNightly`) }}
            <a href="https://intentic.dev/docs/publish-extension/" target="_blank" rel="noreferrer noopener" class="ml-1 text-link hover:underline">
                {{ t(`sandbox.extensionsBrowse.howPublishingWorks`) }}
            </a>
            <a
                v-if="isOfficial"
                :href="OFFICIAL_REGISTRY_URL"
                target="_blank"
                rel="noreferrer noopener"
                class="ml-2 whitespace-nowrap text-link hover:underline"
            >
                {{ t(`sandbox.extensionsBrowse.registry`) }}
            </a>
        </p>
    </div>
</template>
