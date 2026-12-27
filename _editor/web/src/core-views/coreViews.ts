import type { ViewRegistration } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { embedded } from "../app/environments/nativeApp";
import { isOwnSandbox } from "../app/environments/presence/ownSandbox";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { askSources } from "../features/asks/askSources";
import { nativeAppsQuery } from "../features/run/apps/nativeAppsQuery";
import { inboxBadgeOf, inboxRowsOf, inboxSources } from "../features/inbox/inboxSources";
import { supportsRoute } from "../client/sandbox/useDaemonRoutes";
import { ASKS_VIEW_ID, INBOX_VIEW_ID, RUN_VIEW_ID, viewDetects } from "../workbench/views/registry";

// Stay in-app rather than move to `_extensions/*`: each touches privileged internals a clean extension can't reach.
// - directory-ui: DirectoryUiHost's sandboxed-iframe bridge, shared with the workspace file-open path.
// - run: Apps, every app the repositories declare, in the sandbox and on the owner's computers together (preview targets,
//   device runs, terminals). Its id stays `run`, the Run view's until 2026-12-19, so pinned tiles and links still open it.
// - inbox: every extension's findings together (api.inbox), which no one extension may read of another.
// - asks: every ask together, the host's own (needs, parked turns, held wakes, access requests, extensions waiting) and
//   each extension's (api.asks), answered with the chat's own cards.
// Everything else separable has moved to a package, via extension-host/builtins.ts.

// The Apps view's own read, its key as it stands now, which is how a view hands one over.
const appsQuery = () => {
    const { queryKey, queryFn } = nativeAppsQuery();
    return { queryKey: queryKey.value, queryFn };
};

export const coreViews = (inApp: () => boolean = embedded): readonly ViewRegistration[] => [
    {
        id: RUN_VIEW_ID,
        label: t(`run.view.title`),
        surface: `rail`,
        // A workspace with software in it: at least one repository (a git repository, or a workspace root Start can run).
        // There it says what apps there are and where each runs, or, before any repository declares one, how to make one
        // runnable. A workspace of documents alone has nothing to run and nothing to make runnable, so it gets no Apps tile.
        // The Android app draws its own dock, whose Apps tab always stands (Dock.kt), so there the view always answers:
        // without it the tab put a new sandbox's reader back on the board, saying nothing. The sandbox a PC with Intentic OS
        // came with is where that PC's programs go, so it always has it on that PC.
        detect: (repos) => (repos.length === 0 && !inApp() && !isOwnSandbox(activeSandboxId.value) ? [] : [{ key: RUN_VIEW_ID, title: t(`run.view.title`), icon: `apps` }]),
        // The programs installed on every computer, asked of each of them, which the page's docks wait on; its lanes are
        // read by the tile's own badge.
        warm: () => (supportsRoute(`nativeApps.state`) ? [appsQuery()] : []),
        view: async () => (await import(`../features/run/RunView.vue`)).default,
    },
    {
        id: INBOX_VIEW_ID,
        label: t(`inbox.title`),
        surface: `rail`,
        // A source whose own view would have shown: the forges or PostHog connected, the issues extension on.
        detect: (repos, capabilities) =>
            inboxSources().some(({ owner, source }) => viewDetects(owner, source.view, repos, capabilities)) ? [{ key: INBOX_VIEW_ID, title: t(`inbox.title`), icon: `inbox` }] : [],
        // What the findings owe the reader, every source's own rule; the agents on the rest ride the running mark.
        badge: () =>
            inboxBadgeOf(inboxRowsOf(inboxSources()), {
                owed: (count) => t(`inbox.badge.owed`, { count }, count),
                working: (count) => t(`inbox.badge.working`, { count }, count),
            }),
        warm: () => inboxSources().flatMap(({ source }) => source.warm?.() ?? []),
        view: async () => (await import(`../features/inbox/InboxView.vue`)).default,
    },
    {
        id: ASKS_VIEW_ID,
        label: t(`asks.title`),
        surface: `rail`,
        // Always there, in More and the palette; its badge brings it onto the rail by itself. The badge is the shell's
        // (shell/rail/sectionTiles.ts), since it reads the sandbox's needs, fleet and requests, which a view's pure badge
        // function cannot.
        detect: () => [{ key: ASKS_VIEW_ID, title: t(`asks.title`), icon: `asks` }],
        warm: () => askSources().flatMap(({ source }) => source.warm?.() ?? []),
        view: async () => (await import(`../features/asks/AsksView.vue`)).default,
    },
    {
        id: `directory-ui`,
        label: t(`views.coreViews.ui`),
        surface: `directory`,
        // A repo shipping its own sandboxed UI (.intentic/ui/index.html, the agent-authored Tier-2 surface).
        detect: (repos) =>
            repos
                .filter((repo) => repo.directoryUi)
                .map((repo) => ({
                    key: repo.repo,
                    title: repo.repo,
                    icon: `sparkles`,
                    repo: repo.repo,
                    props: { dir: repo.repo },
                })),
        view: async () => (await import(`../features/workspace/directory-ui/DirectoryUiHost.vue`)).default,
    },
];
