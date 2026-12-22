<script setup lang="ts">
import { Await, Button, Icon, Notice, noticeOf, Page, PageAction, PageHeader, Row, RowGroup, Section, SkeletonRows, ui } from "@intentic/extension-ui";
import { computed, onMounted, ref, toRef, watch } from "vue";
import AddAppDialog from "./AddAppDialog.vue";
import { groupTests } from "./appTests";
import { host } from "./host";
import { listTerminals, useTerminals } from "./terminals";
import { useApps } from "./useApps";
import { useTests } from "./useTests";
import { t } from "./i18n.js";

// One repository's tests. A monorepo lists its apps' tests (`_apps/<name>`) and its libraries' (`_libs/*`, the root), and
// adds apps from the daemon's templates; any other repository with tests is one flat list. Every run is its own tmux
// session in the one global terminal, so a second Run never collides with one still going. Starting, stopping and
// previewing an app is the core Apps view's, which lists the same `_apps/` instances and run.json targets (until
// 2026-12-20 this view was Apps and did both).

const props = defineProps<{ repo: string; monorepo: boolean }>();
const repo = toRef(props, `repo`);
const { projects, error: testsError, loaded: testsLoaded, runTests: postRunTests } = useTests(repo);
const { apps, templates, error: appsError, addApps, refresh } = useApps(repo, () => props.monorepo);
const openFocused = (session: string): void => host().terminal.open(session);

const busy = ref(false);
const actionError = ref<string | undefined>(undefined);
const addOpen = ref(false);
// One-shot tmux session; `adding` clears once the daemon's sweep sees the shell back at its prompt (the watch below).
// The key uses an underscore (`--add_apps`) so it can't collide with a test run's panel-<repo>--<name>__test.
const adding = ref(false);
const ADD_SESSION = `panel-${props.repo}--add_apps`;
// Whether the session has been seen alive; absence means finished only after presence, not on kickoff.
let sawAdd = false;

const grouped = computed(() => groupTests(projects.value, props.repo));
const appEntries = computed(() => [...grouped.value.apps.entries()]);
const label = (dir: string): string => (dir === props.repo ? `root` : dir.slice(`${props.repo}/`.length));

// A per-library-dir test session suffix, distinct from every app's (`<slug>__test`).
const libSuffix = (dir: string): string =>
    `${label(dir)
        .replace(/[^a-z0-9]+/g, `-`)
        .replace(/^-+|-+$/g, ``)
        .toLowerCase()}__test`;

const act = async (action: () => Promise<void>): Promise<void> => {
    actionError.value = undefined;
    busy.value = true;
    try {
        await action();
    } catch (err) {
        actionError.value = err instanceof Error ? err.message : t(`testsView.actionFailed`);
    } finally {
        busy.value = false;
    }
};

// Runs the tests of these repo-relative dirs in a one-shot session (panel-<repo>--<suffix>), then focuses it in the
// global terminal, which is where the result is read.
const runTests = (suffix: string, dirs: readonly string[]): Promise<void> =>
    act(async () => {
        if (dirs.length === 0) {
            return;
        }
        await postRunTests(
            suffix,
            dirs.map((dir) => (dir === props.repo ? `` : dir.slice(`${props.repo}/`.length))),
        );
        openFocused(`panel-${props.repo}--${suffix}`);
    });

// Watches the shared, push-updated terminals list for the add-apps session to end, then clears the spinner and reads the
// apps again. `sawAdd` guards against reading absence as an ending before it was ever seen.
const { sessions } = useTerminals();
watch(sessions, (list) => {
    if (!adding.value) {
        return;
    }
    if (list.some((session) => session.name === ADD_SESSION && session.running)) {
        sawAdd = true;
        return;
    }
    if (sawAdd) {
        sawAdd = false;
        adding.value = false;
        void refresh();
    }
});

// Kicks off the add-apps job and focuses its terminal tab, the live install log that survives navigation.
const add = (entries: { template: string; name: string }[]): Promise<void> =>
    act(async () => {
        adding.value = true;
        sawAdd = false;
        try {
            await addApps(entries);
        } catch (err) {
            adding.value = false;
            throw err;
        }
        openFocused(ADD_SESSION);
    });

// Recovers 'Adding…' after a reload with a one-shot terminals read, since the shared list may not have answered yet.
// No unmount teardown: the watcher is scope-bound and retires with this view.
onMounted(async () => {
    if (!props.monorepo) {
        return;
    }
    // allow(silent-catch): a list that cannot be read shows no add in progress; the shared list answers for it a moment later
    const listed = await listTerminals().catch(() => undefined);
    if (listed?.some((session) => session.name === ADD_SESSION && session.running)) {
        adding.value = true;
        sawAdd = true;
    }
});
</script>

<template>
    <div class="h-full min-h-0 overflow-auto">
        <Page width="wide">
            <PageHeader :title="t(`extension.tests`)">
                <template #actions>
                    <PageAction
                        v-if="monorepo && templates.length > 0"
                        icon="plus"
                        :label="t(`testsView.addApp`)"
                        :disabled="busy || adding"
                        @click="addOpen = true"
                    />
                    <PageAction
                        v-else-if="!monorepo && projects.length > 1"
                        icon="play"
                        :label="t(`testsView.runAll`)"
                        primary
                        @click="runTests('all-tests', projects)"
                    />
                </template>
            </PageHeader>

            <!-- A read that never answered says so where the list would be; up here, only what the list cannot say. -->
            <Notice v-if="testsError && testsLoaded.state !== `failed`" :of="noticeOf(testsError)" class="mb-4" />
            <Notice v-if="monorepo && appsError" :of="noticeOf(appsError)" class="mb-4" />
            <Notice v-if="actionError" :of="noticeOf(actionError)" class="mb-4" />
            <div v-if="adding" class="mb-4 flex items-center gap-2 text-xs text-muted">
                <Icon name="spinner" spin />
                {{ t(`testsView.addingAppsFollowProgress`) }}
            </div>

            <!-- Remembered per repo, since each has its own tests; until then, the list's own rows: a glyph, a path, Run. -->
            <Await :of="testsLoaded" :imprint="`repo-apps.tests:${repo}`">
                <template #fallback>
                    <RowGroup role="status" aria-busy="true" :aria-label="t(`testsView.readingRepositorysTests`)">
                        <SkeletonRows :rows="3" control />
                    </RowGroup>
                </template>
                <div v-if="projects.length === 0" :class="ui.emptyState()">
                    {{ t(`testsView.noVitestProjectsFound`) }}
                </div>

                <template v-else-if="monorepo">
                    <Section v-if="appEntries.length > 0" :label="t(`testsView.apps`)" :heading="3">
                        <RowGroup>
                            <Row v-for="[name, dirs] in appEntries" :key="name" icon="box">
                                <template #title><span class="block truncate font-mono font-normal">{{ name }}</span></template>
                                <template #control>
                                    <Button :label="t(`testsView.run`)" size="small" tier="boring" @click="runTests(`${name}__test`, dirs)">
                                        <template #icon><Icon name="play" /></template>
                                    </Button>
                                </template>
                            </Row>
                        </RowGroup>
                    </Section>

                    <!-- _libs/* and the repository's root. -->
                    <Section v-if="grouped.libraries.length > 0" :class="{ 'mt-6': appEntries.length > 0 }" :label="t(`testsView.libraries`)" :heading="3">
                        <template v-if="grouped.libraries.length > 1" #actions>
                            <Button :label="t(`testsView.runAll`)" size="small" tier="boring" @click="runTests('all-tests', grouped.libraries)">
                                <template #icon><Icon name="play" /></template>
                            </Button>
                        </template>
                        <RowGroup>
                            <Row v-for="dir in grouped.libraries" :key="dir" icon="bolt">
                                <template #title><span class="block truncate font-mono font-normal">{{ label(dir) }}</span></template>
                                <template #control>
                                    <Button :label="t(`testsView.run`)" size="small" tier="boring" @click="runTests(libSuffix(dir), [dir])">
                                        <template #icon><Icon name="play" /></template>
                                    </Button>
                                </template>
                            </Row>
                        </RowGroup>
                    </Section>
                </template>

                <!-- Any other repository: one flat list over every project (Run all is in the header). -->
                <RowGroup v-else>
                    <Row v-for="dir in projects" :key="dir" icon="bolt">
                        <template #title><span class="block truncate font-mono font-normal">{{ label(dir) }}</span></template>
                        <template #control>
                            <Button tier="boring" :label="t(`testsView.run`)" size="small" @click="runTests(libSuffix(dir), [dir])">
                                <template #icon><Icon name="play" /></template>
                            </Button>
                        </template>
                    </Row>
                </RowGroup>
            </Await>
        </Page>
        <AddAppDialog v-if="monorepo" v-model:visible="addOpen" :templates="templates" :apps="apps" @submit="add" />
    </div>
</template>
