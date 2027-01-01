<!-- THE APPS VIEW (the Run view until 2026-12-19, still at /ext/run so pins and links keep working): every app there is to
     open or start, as icons in one grid. First the apps of the reader's own repositories, on a pane of glass, one icon each
     whichever machine it runs on (own/OwnApps.vue); then the programs installed in each place, the sandbox and then each of
     the owner's computers (apps/AppDock.vue). Until 2026-12-29 it was a lane per place, icons over rows on each, and an app
     was a row in up to three of them. Beside the page, an index of what needs somebody, what runs and the places
     (runIndex.ts, `?show=`), once there is more than one place. An app's window is its preview; its address, ports and log
     are the details its card holds, and every port the sandbox listens on is behind the Ports action. The repository picker
     at the top right narrows the reader's own apps to one repository, the open project to its own; a link from a
     repository's row in the Workspace arrives picked. It never narrows the installed programs: a pick is remembered across
     visits, so hiding them behind one hid them for good. Get apps, beside the picker, puts the catalog in the page's place,
     and an app's page in the catalog's, each with its own address (apps/appsRoute.ts). -->
<script setup lang="ts">
import { deviceOfPlace } from "@intentic/sandbox-contract/schemas/native-apps";
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import {
    type ActionItem,
    Button,
    EmptyState,
    Icon,
    Notice,
    OverflowActions,
    PageAction,
    type PickerOption,
    ProjectChip,
    providePageBack,
    RepoPicker,
    type RepoPickerAll,
    Section,
    SplitView,
    ui,
    useDevice,
    usePageBack,
    useRailMemory,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, provide, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { projectScope, setProjectScope, withinScope } from "../../app/projectScope";
import { here, page } from "../../lib/routes/links";
import { composeAgent } from "../../models/fleet/agentActions";
import { runFileFix } from "../../models/runs/runFixes";
import { useDevices } from "../../models/sandbox/devices/useDevices";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import FixWithAgent from "../../parts/fleet/FixWithAgent.vue";
import { sectionReachable } from "../../workbench/views/registry";
import AppPage from "./apps/AppPage.vue";
import AppDock from "./apps/AppDock.vue";
import { APPS_ROUTE, useAppsRoute } from "./apps/appsRoute";
import { archiveProblemWords, blockWords, placeName } from "./apps/appWords";
import { withHit } from "./apps/debianArchive";
import GetApps from "./apps/GetApps.vue";
import { DEBIAN_ARCHIVE, useDebianArchive } from "./apps/useDebianArchive";
import { ICON_GRID } from "./apps/iconGrid";
import { appPlaceOfLane, placesWithApps } from "./apps/nativeApps";
import { APP_PRESSES, APPS_STATE, useAppPresses, useNativeApps } from "./apps/useNativeApps";
import { RUN_ACTIONS, useRunActions } from "./runActions";
import OwnApps from "./own/OwnApps.vue";
import { showOf } from "./runIndex";
import { hiddenActive, narrowLanes, runningCount } from "./runLanes";
import RunRail from "./RunRail.vue";
import { SANDBOX } from "./runRows";
import { useRunIndex } from "./useRunIndex";
import { useRunLanes } from "./useRunLanes";
import { useStanding } from "./useStanding";

const t = useT();
const route = useRoute();
const router = useRouter();

// Mounted is shown: the live sandbox apps and the computers' lists are read while the view is up, and no longer.
const visible = ref(true);
// The programs with a window installed in each place: every place with one is a lane, for them.
const nativeApps = useNativeApps(visible);
const docked = computed(() => new Set([...placesWithApps(nativeApps.state.value)].map((place) => deviceOfPlace(place) ?? SANDBOX)));
const { declared, readError, readAgain, repos, live, lanes: allLanes, settled: lanesSettled } = useRunLanes(visible, undefined, docked);
const { openFile } = useWorkspaceTabs();

// The open project's repositories; the rest are counted on its chip.
const inProject = computed(() => repos.value.filter(({ repo }) => withinScope(repo)));
const projectHidden = computed(() => repos.value.length - inProject.value.length);

// The picked repository lives in the address (`?repo=`), so a link from the Workspace opens on it and Back works; one the
// workspace no longer has falls back to every repository.
const inAddress = computed<string | undefined>({
    get: () => inProject.value.find(({ repo }) => repo === route.query[`repo`])?.repo,
    set: (repo) => void router.replace({ query: { ...route.query, repo } }),
});
// Remembered across visits; every pick is written through here, so showing every repository again is remembered too.
const picked = useRailMemory(`run.repo`, inAddress, () => inProject.value.map(({ repo }) => repo));
const lanes = computed(() => narrowLanes(allLanes.value, picked.value, docked.value));
const hidden = computed(() => hiddenActive(allLanes.value, lanes.value));
// Read: the files have answered (or failed to). Before that an empty view is only not known yet.
const read = computed(() => declared.value !== undefined || readError.value !== undefined);
// THE PAGE IS DRAWN ONCE, WHOLE. Its parts come with different answers (what the files declare, what is installed, the
// apps on the ports, what runs on each computer), and a second place brings the index over them all: each drawn as it
// came, what stood under it moved down three times under the finger reaching for it (2026-12-26). A phone's: a wide
// window has each as it comes, as ever.
const { mobile } = useDevice();
const standing = useStanding(
    read,
    computed(() => !mobile.value || (lanesSettled.value && nativeApps.settled.value)),
);

// What the page shows of all that, and the column beside it that says so (useRunIndex.ts).
const index = useRunIndex({ route, router, all: allLanes, picked, state: nativeApps.state, read: standing });
const { scope, search, at, own, installed, under, bare } = index;

const repoOptions = computed<PickerOption[]>(() =>
    inProject.value.map(({ repo, declared: file }) => {
        const count = runningCount(allLanes.value, repo);
        const targets = file?.targets.length ?? 1;
        return {
            value: repo,
            label: repo,
            icon: `folder`,
            description: count > 0 ? t(`run.view.runningCount`, { count }, count) : t(`run.view.targetsCount`, { count: targets }, targets),
            mono: true,
        };
    }),
);
const everyRepo = computed<RepoPickerAll>(() => {
    const count = runningCount(allLanes.value);
    return { description: t(`run.view.runningCount`, { count }, count) };
});

const actions = useRunActions(router, live, lanes, visible);
provide(RUN_ACTIONS, actions);

/* ---- Programs with a window: the docks, Get apps and an app's page ---------------------------------------------- */

const apps = useAppsRoute(route, router);
const presses = useAppPresses(router);
provide(APPS_ROUTE, apps);
provide(APPS_STATE, nativeApps.state);
provide(APP_PRESSES, presses);

// Get apps or an app's page is on screen; an address naming one on a daemon without apps shows the lanes.
const screen = computed(() => (nativeApps.available.value ? apps.screen.value : { kind: `lanes` as const }));
const placeAsked = computed(() => {
    const places = nativeApps.state.value?.places ?? [];
    return places.find((info) => info.place === apps.forPlace.value) ?? places[0];
});
// Debian's other apps: a search of its own, never mixed into the polled catalog. One app opened by its address is
// looked up once the catalog has answered and does not already list it.
const debian = useDebianArchive(
    apps.search,
    computed(() => placeAsked.value?.place),
);
provide(DEBIAN_ARCHIVE, debian);
const listing = computed(() => {
    const now = screen.value;
    if (now.kind !== `app`) {
        return undefined;
    }
    return nativeApps.state.value?.listings.find((entry) => entry.id === now.listing) ?? debian.hit(now.listing)?.listing;
});
const pageState = computed(() => {
    const base = nativeApps.state.value;
    if (base === undefined) {
        return undefined;
    }
    const now = screen.value;
    if (now.kind !== `app`) {
        return base;
    }
    const extra = debian.hit(now.listing);
    return extra === undefined ? base : withHit(base, extra);
});
const pageReading = computed(() => listing.value === undefined && debian.reading.value);
const pageMissing = computed(() => {
    const problem = debian.loadProblem.value;
    return listing.value === undefined && problem !== undefined ? archiveProblemWords(problem) : undefined;
});
watch(
    () => {
        const now = screen.value;
        const state = nativeApps.state.value;
        if (now.kind !== `app` || state === undefined || state.listings.some((entry) => entry.id === now.listing)) {
            return undefined;
        }
        return now.listing;
    },
    (id) => {
        if (id !== undefined) {
            void debian.load(id);
        }
    },
    { immediate: true },
);
const title = computed(() => {
    if (screen.value.kind === `lanes`) {
        return t(`run.view.title`);
    }
    return screen.value.kind === `app` ? (listing.value?.name ?? t(`run.apps.getApps`)) : t(`run.apps.getApps`);
});
// With one place there is nothing to go around: the page is that place's lane. Each computer is a place, and the shell
// has them read before the lanes are, so a phone's index stands from the start and is not put in over them.
const { devices: computers } = useDevices({ poll: false });
const railed = computed(() => screen.value.kind === `lanes` && (allLanes.value.length > 1 || (!standing.value && mobile.value && computers.value.length > 0)));
// The way up from Get apps to the lanes, and from an app's page to Get apps, is the arrow before the title.
const shellBack = usePageBack();
providePageBack(
    computed(() => {
        if (screen.value.kind === `lanes`) {
            return shellBack.value;
        }
        return { label: screen.value.kind === `app` ? t(`run.apps.backToGetApps`) : t(`run.apps.backToApps`), go: apps.back };
    }),
);
const scrollKey = computed(() =>
    screen.value.kind === `app` ? `app:${screen.value.listing}` : `${screen.value.kind}:${picked.value ?? ``}:${showOf(scope.value) ?? ``}`,
);
// Get apps answers for the place the page stands on, and for the words that found nothing here.
const getApps = (words?: string): void => apps.openCatalog(scope.value.kind === `place` ? appPlaceOfLane(scope.value.place) : undefined, words);

// The picked repository's file: the source of truth, opened where it is edited.
const pickedFile = computed(() => (picked.value === undefined ? undefined : declared.value?.find((entry) => entry.repo === picked.value)));
const fileName = RUN_TARGETS_FILE.split(`/`).at(-1) ?? RUN_TARGETS_FILE;
// Files that do not parse, in what is shown: said first, since a target missing from a lane is otherwise unexplained.
const broken = computed(() => (declared.value ?? []).filter((entry) => entry.error !== undefined && withinScope(entry.repo) && (picked.value ?? entry.repo) === entry.repo));

// Every port the sandbox listens on, its apps' and its own, is the Sandbox's Ports page: a detail behind the apps.
const portsLink = here(page.sandboxSettings(`ports`));
const portsShown = computed(() => sectionReachable(portsLink));

// On a phone the lanes start under one line of head: the pick of a repository stays on it, and what is pressed now and then
// is behind its ⋯, everything shared from here among it.
const sharedLink = here(page.sandboxSettings(`public`));
const more = computed((): ActionItem[] => {
    const file = pickedFile.value;
    return [
        ...(nativeApps.available.value ? [{ id: `get`, label: t(`run.apps.getApps`), icon: `plus`, run: () => getApps() } satisfies ActionItem] : []),
        ...(portsShown.value ? [{ id: `ports`, label: t(`run.view.portsPage`), icon: `ports`, run: () => void router.push(portsLink) } satisfies ActionItem] : []),
        ...(sectionReachable(sharedLink)
            ? [{ id: `shared`, label: t(`shareLinks.shareLinkDialog.allShared`), icon: `share`, run: () => void router.push(sharedLink) } satisfies ActionItem]
            : []),
        ...(file === undefined ? [] : [{ id: `file`, label: t(`run.view.editFile`, { file: fileName }), icon: `file-edit`, run: () => openFile(file.path) } satisfies ActionItem]),
    ];
});

// Nothing says how to run anything: no app and no program at all, or, with a repository picked, nothing of it (the
// programs installed in a place are drawn all the same). Said on the page of everything alone.
const nothing = computed(() => {
    if (!standing.value || broken.value.length > 0 || scope.value.kind !== `all` || search.value.trim() !== ``) {
        return false;
    }
    const repo = picked.value;
    return repo === undefined ? own.value.length + installed.value.length === 0 : !own.value.some(({ spots }) => spots[0].item.repo === repo);
});

// Computers whose list could not be read, on the page that speaks for them: an app missing there is not one that is down.
const unread = computed(() => under.value.flatMap(({ place, listError }) => (listError === undefined ? [] : [{ place, reason: listError }])));
// Why the computer the page is about takes no run now, and where that is changed.
const blocked = computed(() => under.value.find(({ place, block }) => place === at.value && block !== undefined));

const makeRunnable = (): void => {
    if (picked.value !== undefined) {
        composeAgent(t(`preview.previewPanel.makeStartablePrompt`, { repo: picked.value }));
    }
};

const EXAMPLE = `{
  "targets": [
    { "name": "web", "command": "pnpm dev" },
    {
      "name": "app",
      "device": "my-pc",
      "build": "cargo xwin build --release --target x86_64-pc-windows-msvc",
      "artifact": "target/x86_64-pc-windows-msvc/release/app.exe"
    }
  ]
}`;
</script>

<template>
    <SplitView :title width="wide" scroll="page" :scroll-key="scrollKey">
        <template v-if="railed" #rail>
            <RunRail v-model:query="search" :whole="index.whole.value" :places="index.places.value" :scope="showOf(scope) ?? ``" @scope="index.setScope" />
        </template>

        <template v-if="screen.kind === `lanes`" #actions>
            <!-- What the picked repository leaves out, beside the pick that does, and the way to it. -->
            <button v-if="hidden > 0" type="button" :class="ui.textButton()" data-show-hidden @click="picked = undefined">
                {{ t(`run.view.inOtherRepositories`, { count: hidden }, hidden) }}
            </button>
            <!-- The open project, and the way out of it: the same scope every other area narrows by. -->
            <ProjectChip :project="projectScope" :hidden="projectHidden" noun="repositories" @clear="setProjectScope(undefined)" />
            <RepoPicker v-model="picked" :repos="repoOptions" :all="everyRepo" />
            <OverflowActions v-if="mobile" :actions="more" :header="t(`run.view.title`)" />
            <PageAction
                v-if="!mobile && pickedFile !== undefined"
                quiet
                icon="file-edit"
                :label="t(`run.view.editFile`, { file: fileName })"
                :hint="pickedFile.path"
                @click="openFile(pickedFile.path)"
            />
            <RouterLink
                v-if="!mobile && portsShown"
                :to="portsLink"
                :class="ui.iconButton({ size: `lg` }, `text-base in-[.view-header]:size-7 in-[.view-header]:text-sm`)"
                :aria-label="t(`run.view.portsPage`)"
                v-tooltip.bottom="t(`run.view.portsPage`)"
            >
                <Icon name="ports" />
            </RouterLink>
            <Button v-if="!mobile && nativeApps.available.value" tier="boring" size="small" :label="t(`run.apps.getApps`)" data-get-apps @click="getApps()">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <template #strips>
            <Notice v-if="readError !== undefined" tone="danger" size="sm" :retry="() => void readAgain()">{{ readError }}</Notice>
            <Notice v-for="entry in broken" :key="entry.repo" tone="danger" size="sm">
                <span class="font-mono">{{ entry.path }}</span>: {{ entry.error }}
                <template #actions>
                    <FixWithAgent :fix="runFileFix({ repo: entry.repo, reason: entry.error!, title: t(`run.view.fileUnreadable`) })" />
                </template>
            </Notice>
            <Notice v-for="{ place, reason } in unread" :key="place" tone="warning" size="sm">{{ t(`run.view.listFailed`, { device: place, reason }) }}</Notice>
            <Notice v-if="blocked?.block !== undefined" tone="info" size="sm">
                {{ placeName(blocked.place) }}: {{ blockWords(blocked.block) }}
                <template v-if="blocked.block !== `offline`" #actions>
                    <RouterLink :to="here(page.capabilities(blocked.place))" :class="ui.textButton()">{{ t(`run.view.openCard`) }}</RouterLink>
                </template>
            </Notice>
            <Notice v-if="actions.sandboxFailure.value !== undefined" tone="danger" size="sm">
                {{ actions.sandboxFailure.value.text }}
                <template v-if="actions.sandboxFailure.value.fix !== undefined" #actions><FixWithAgent :fix="actions.sandboxFailure.value.fix" /></template>
            </Notice>
            <Notice v-if="actions.failure.value !== undefined" tone="danger" size="sm">{{ actions.failure.value }}</Notice>
            <Notice
                v-if="presses.failure.value !== undefined"
                :of="presses.failure.value.notice"
                size="sm"
                :dismiss-label="t(`ui.action.dismiss`)"
                @dismiss="presses.failure.value.dismiss()"
            />
        </template>

        <template #detail>
            <GetApps v-if="screen.kind === `catalog`" :state="nativeApps.state.value" :place="placeAsked" />
            <AppPage v-else-if="screen.kind === `app`" :state="pageState" :listing :reading="pageReading" :missing="pageMissing" :wanted="placeAsked?.place" />
            <div v-else class="flex flex-col gap-8">
                <Section v-if="!standing">
                    <template #label><span class="skeleton inline-block h-2 w-32 align-middle" /></template>
                    <div class="p-2.5" :class="ICON_GRID" aria-hidden="true">
                        <span v-for="icon in 6" :key="icon" class="flex flex-col items-center gap-2 py-2">
                            <span class="skeleton size-11 rounded-xl" /><span class="skeleton h-2 w-12" />
                        </span>
                    </div>
                </Section>
                <!-- Nothing says how to run it: an agent can work that out, or the file can be written by hand. -->
                <EmptyState
                    v-if="nothing"
                    icon="apps"
                    :title="picked === undefined ? t(`run.view.nothingToRun`) : t(`run.view.declaresNothing`)"
                    :line="picked === undefined ? t(`run.view.nothingToRunLine`) : `${picked}/${RUN_TARGETS_FILE}`"
                >
                    <template v-if="picked !== undefined" #actions>
                        <Button tier="accent" :label="t(`preview.previewPanel.makeStartable`)" size="small" @click="makeRunnable">
                            <template #icon><Icon name="sparkles" /></template>
                        </Button>
                    </template>
                    <pre :class="ui.output(`mx-auto mt-4 max-w-full`)">{{ EXAMPLE }}</pre>
                </EmptyState>

                <template v-if="standing || !mobile">
                    <OwnApps
                        v-if="own.length > 0"
                        :apps="own"
                        :every="index.every.value"
                        :at="at"
                        :badge="index.badge.value"
                        :show-repo="picked === undefined && inProject.length > 1"
                        :fold="scope.kind === `all` && search.trim() === ``"
                    />
                    <template v-if="nativeApps.state.value !== undefined">
                        <AppDock
                            v-for="{ lane, dock } in installed"
                            :key="lane.place"
                            :items="dock"
                            :lane="lane.place"
                            :place="nativeApps.state.value.places.find((info) => info.place === appPlaceOfLane(lane.place))"
                            :state="nativeApps.state.value"
                        />
                    </template>
                </template>

                <EmptyState v-if="bare !== undefined" size="page" class="py-10" :title="bare">
                    <template v-if="search.trim() !== `` && nativeApps.available.value" #actions>
                        <Button tier="accent" size="small" :label="t(`run.view.lookInGetApps`)" @click="getApps(search.trim())" />
                    </template>
                </EmptyState>
            </div>
        </template>
    </SplitView>
</template>
