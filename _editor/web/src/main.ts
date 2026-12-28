// In production every lazy view's CSS is extracted into the initial stylesheet; this virtual module gives dev the same
// stable style set before the app mounts.
import { installDevStyles } from "virtual:intentic-dev-styles";
import {
    armAgentControls,
    installChunkRecovery,
    installUi,
    isStaleChunkError,
    loadChunk,
    provideAgentRunFace,
    recoverStaleChunk,
} from "@intentic/ui";
import { installMotionRest } from "@intentic/ui/motion";
import { highlightInWorker } from "@intentic/ui/markdown";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { computed, createApp, defineAsyncComponent, watch } from "vue";
import App from "./App.vue";
import { startAppI18n } from "./app/i18n";
import { initAnalytics, noteCommandRun } from "./app/analytics";
import { sandboxAnalyticsGate } from "./features/sandbox/analytics/analyticsGate";
import { useAuth } from "./client/auth/useAuth";
import { startAudienceSync } from "./client/sandbox/audienceSync";
import { installShownAddresses } from "./client/endpoint/shownAddress";
import { installSandboxFaces } from "./client/sandbox/sandboxFaces";
import { askListAhead } from "./client/sandbox/useSandbox";
import { directMode } from "./client/directory/directState";
import { apiClient } from "./lib/useApi";
import { startAccountPreferences } from "./app/accountPreferences";
import { startDesktopPreferences } from "./app/preferences/desktopPreferences";
import { dropOutdatedMirrors } from "./app/buildEpoch";
import { dropTranscriptStore } from "./models/conversations/transcript/transcriptCache";
import { describeError, installClientDiagnostics, reportAutomaticReloads, reportClient, sendClientDiagnosticsWith } from "./app/clientDiagnostics";
import { postClientDiagnostics } from "./client/sandbox/clientReport";
import { localFace } from "./app/environments/local";
import { localRosterAtStart } from "./features/sandbox/gates/localRoster";
import { sleep } from "@intentic/base/async";
import { installDesktopFullscreen, installDesktopLinks, installDesktopOpener } from "./app/environments/desktop";
import { installAppOffer } from "./workbench/commands/appInstall";
import { countCommandRuns } from "./workbench/commands/useCommands";
import { installComposingEnterGuard, installModEnterSubmit } from "@intentic/ui/keys";
import { installPerfConsole, installPerfReporter, observeLongFrames } from "./app/perf/perf";
import { watchDragFrames } from "./app/perf/dragFrames";
import { markBoot } from "./app/perf/boot";
import { watchStalledQueries } from "./app/perf/queryStalls";
import { type ReportFields, startRequestRateReports } from "./app/perf/requestRate";
import { takeCarriedCount } from "./client/transport/muxCarrier";
import { startStreamMux } from "./client/endpoint/useEndpoint";
import { windowLabel } from "./lib/windows/windowRole";
import { attended } from "./workbench/window/attended";
import { onScreen } from "./workbench/window/onScreen";
import { startUnattendedReads } from "./workbench/window/unattendedReads";
import { shareQueriesAcrossWindows, siblingWindows } from "./lib/windows/siblingQueries";
import { installRenderTrace } from "./app/perf/renderTrace";
import { queryClient, readPersistedQueriesEarly } from "./lib/queryPersistence";
import { installSkeletonPersistence, readImprintsEarly } from "./lib/skeletonPersistence";
import { activeSandboxId } from "./app/storage/activeSandbox";
import { loadContract } from "./client/sandbox/daemon/contract";
import { installSelfHeal, purgeIfMarked, reportStartupError } from "./app/selfHeal";
import { watchPageLeaving } from "@intentic/ui/reload-reason";
import { installDocumentAppearance } from "./features/settings/documentAppearance";
import { installTextZoom } from "./workbench/window/textZoom";
import "./features/sandbox/switching/sandboxScope";
import "./models/sandbox/sandboxScreen";
import "./extension-host/hostModules";
import { readExtensionClassesEarly } from "./extension-host/classes/extensionClasses";
import { coreViews } from "./core-views/coreViews";
import { provideBuiltinViews } from "./workbench/views/registry";
import { provideHubSources } from "./workbench/hub/useHubSearch";
import { provideHostedRebuildStep } from "./models/sandbox/environment/hostedRebuildStep";
import { useHubSearchSources } from "./shell/hubSearchSources";
import AgentRunFace from "./parts/providers/AgentRunFace.vue";
import { openInPage, router } from "./router";
import { whileAppOpens } from "./models/home/thisComputerAway";
import { installStartHooks } from "./router/startHooks";
import { startEditorRunners } from "./shell/editorRunners";
import { productRouteWords, productWords, routePatternOf } from "./router/routePattern";
import { installNotificationTaps } from "./workbench/notifications/notificationTaps";
import { installWebChunkRecovery } from "./lib/platform/chunkRecovery";
import { installHandOffs } from "./lib/platform/handOffs";
import { installOfflineCopy } from "./workbench/offline/appWorker";
import "./styles.css";

// The bundle has arrived and evaluated: everything above was a static import (boot.ts times the rest of the start).
markBoot(`main`);

installDevStyles();

// The views the app builds in join the registry extensions register into; it sits below them, so they are handed in.
provideBuiltinViews(coreViews);
// The same for the hubs' search: what it searches names both hubs and their models, which sit above the search itself.
provideHubSources(useHubSearchSources);
// The hosted rebuild step, drawn also on an environment need's chat card, which may not import the sandbox feature.
provideHostedRebuildStep(defineAsyncComponent(() => loadChunk(() => import("./features/sandbox/environment/rebuild/HostedRebuild.vue"))));
// The model on every run button's caret half: the kit draws the button, the app knows the marks and the ladders.
provideAgentRunFace(AgentRunFace);

// Called first: a startup crash after this wipes stored state and reloads once, not needing 'clear site data'.
installSelfHeal();
// Called right after selfHeal, so the wipe below is captured in the crash record too; reports reach the daemon through
// its client, handed in since diagnostics sit below it. A window on a folder of the user's own disk has no daemon behind
// it, only the files sidecar, which keeps no log: there a report has nowhere to go, and is dropped as one with no sandbox.
if (localFace() === undefined) {
    sendClientDiagnosticsWith(postClientDiagnostics);
}
installClientDiagnostics();
reportAutomaticReloads();
// Whether this page is on its way out, for the readers of failures that would otherwise blame the sandbox for its own leaving.
watchPageLeaving();

// A browser that had a sandbox open (the account's key, gone at sign-out) is about to open the shell, whose guard asks the
// platform for the session first: asked now, its round trip runs beside everything below instead of after it, and the
// guard joins it (refresh is single-flight; a settled answer is held as the user).
const returning = activeSandboxId.value !== undefined;
if (returning) {
    const session = useAuth().refresh();
    // the guard asks again and owns the failure (the outage screen, or the sign-in page).
    session.catch(() => undefined);
    // The sandbox list the shell waits on next, asked beside the session check too, and read only as the account the check
    // enters (client/sandbox/useSandbox.ts).
    askListAhead();
    // The sandbox contract, which every daemon call waits on (client/sandbox/daemon/contract.ts): loading now, beside the
    // session check, rather than at the shell's first call. A failure is retried by that call, which owns it.
    // as above.
    loadContract().catch(() => undefined);
}

// A window on a folder of this computer draws the account's sandboxes on its rail from the app's own record until the
// platform's list lands (features/sandbox/gates/localRoster.ts): asked now, beside the start below, and waited on just before
// the mount so the first paint already has them.
const localRoster = localFace() === undefined ? undefined : localRosterAtStart();
const LOCAL_ROSTER_WAIT_MS = 300;

await purgeIfMarked();
dropOutdatedMirrors(dropTranscriptStore);
// The persisted cache's disk read, likewise begun now rather than after the session check (queryPersistence.ts).
if (returning) {
    readPersistedQueriesEarly();
}

// Runs in every window; must follow the purge, so a wipe here is never misread as a preference.
installDocumentAppearance();
// Ctrl+Plus, Ctrl+Minus, Ctrl+0 and Ctrl+wheel step the text size in the desktop app's windows; a tab keeps its browser's zoom.
installTextZoom();

// Code blocks in chat and documents are coloured in a worker, off the thread a reader's taps land on (code.ts).
highlightInWorker();

// Runs in every window too, and does nothing outside the desktop app: there, `target="_blank"` reaches the app only
// because of this.
installDesktopLinks();
// Addresses people read, copy or open are the ones under the sandbox's own domain, once it answers at one.
installShownAddresses();
// A sandbox named only by its address is drawn by the name and logo this account knows it by.
installSandboxFaces();
// The way out of a shell that holds no tabs, and the share sheet of a phone's app.
installHandOffs();
// The app's window going full screen with the page, which no webview does by itself (environments/desktop.ts).
installDesktopFullscreen();
installAppOffer();
installComposingEnterGuard();
// Ctrl+Enter (⌘+Enter) in any form's field submits it, a textarea's included, as Enter does in a one-line field (keys.ts).
installModEnterSubmit();
// Also the app's alone: a loaded workspace is taken to a sandbox picked in a local window without a reload.
installDesktopOpener((path) => whileAppOpens(() => openInPage(path)));

// Loads the SDK only after consent and the page's first idle moment (analytics.ts). An address is reported as its route,
// keeping only the product's own words in it (router/routePattern.ts), and so are a click's region, a rail tile and a
// command run (app/analyticsEvents/productWords.ts).
const words = productWords();
const routeWords = productRouteWords(words);
void initAnalytics(
    (path) => routePatternOf(router, path, routeWords),
    useAuth().user,
    sandboxAnalyticsGate(computed(() => String(router.currentRoute.value.name ?? ``))),
    words,
);
// A command a person runs from the palette, a chord or a menu is counted in those words too (workbench/commands).
countCommandRuns(noteCommandRun);

// Before mount, so a slow first paint's spans land in the ring buffer too (`__intenticPerf` in the console).
installPerfConsole();
// Durable copy of only the SLOW spans; handed in since perf.ts must not import back into the app's graph.
// Keyed by the op alone, so the reporter's per-kind cap holds: with the milliseconds in the message every slow frame of
// a streaming reply was a new kind, and a slow phone sent the queue's whole allowance every few seconds.
installPerfReporter((op, _ms, fields, requestId) =>
    reportClient(`perf.slow`, `slow ${op}`, { level: `warn`, fields, ...(requestId !== undefined ? { requestId } : {}) }),
);
// A frame that held the page past what a reader feels, with the scripts that held it (perf.ts, observeLongFrames).
observeLongFrames((fields) => reportClient(`perf.frame`, `long frame`, { level: `warn`, fields: { ...fields } }));
// Every frame of a resize handle's drag, against a dropped frame's budget (dragFrames.ts).
watchDragFrames();
// A read that never settles, which no slow span can name since a span is filed only when the call ends (queryStalls.ts).
watchStalledQueries(queryClient);
// A read this window and another editor window both show is fetched by one of them (lib/windows/siblingQueries.ts); before
// mount, so the first reads already go through it.
shareQueriesAcrossWindows(
    queryClient,
    () => activeSandboxId.value,
    () => onScreen.value,
);
// On screen with nobody using the app, the window reads once a minute (workbench/window/unattendedReads.ts).
startUnattendedReads(queryClient);
// Where the browser speaks HTTP/1.1 to the daemon, its streams and calls ride one WebSocket (client/transport/muxCarrier.ts);
// before mount, so the first reads already can.
startStreamMux();
// How many daemon calls this window makes and for what, labelled with which window it is (requestRate.ts), and how many
// of them rode the window's socket rather than HTTP/1.1 (client/transport/muxCarrier.ts), where it holds one.
// A period ends when the window goes out of sight, so a hidden window says it on the way out instead of a quarter hour in.
const requestRates = startRequestRateReports(
    windowLabel,
    (): ReportFields => {
        const carried = takeCarriedCount();
        const context = { visible: onScreen.value, attended: attended.value, siblings: siblingWindows() };
        return carried === 0 ? context : { ...context, carried };
    },
    (fields) => reportClient(`perf.requests`, `daemon calls per window`, { level: `warn`, fields }),
);
watch(onScreen, (seen) => (seen ? requestRates.shown() : requestRates.hidden()));

// Push taps and app launches, routed in the open page; before mount, so a launch tap is never dropped unheard.
installNotificationTaps(router);

// Every window reads which words to use (developer or maker) from the sandbox once it answers, so two devices agree.
startAudienceSync();
// And wears the look and reading preferences the account keeps, sending it each one chosen here, so every device the
// person signs in on agrees too. A sandbox opened while the platform is down names an account the platform is not there
// to keep anything for.
startAccountPreferences(
    computed(() => (directMode.value ? null : useAuth().user.value)),
    apiClient.me,
);
// Inside the desktop app, its two faces wear the same of them: the workspace's, carried to This computer and back
// (app/preferences/desktopPreferences.ts), so switching between a sandbox and This computer never resizes the rail.
startDesktopPreferences();

// The reader's language, fetched before a single component renders in the wrong one. On `en` this resolves in the
// same tick; on any other language it is one chunk, and paying for it here is what buys a first paint that is
// already correct instead of one that corrects itself.
await startAppI18n();
markBoot(`i18n`);

// Loading placeholders drawn in their content's last shape remember it per sandbox, in IndexedDB; before anything
// mounts, so the first placeholder already reads the active sandbox's.
installSkeletonPersistence();
if (returning) {
    readImprintsEarly();
    // A page an extension draws is remembered in that extension's classes, and its bundle comes long after.
    readExtensionClassesEarly();
}

// Minimal app-wide wiring: router, PrimeVue, vue-query; server state in useQuery, client state in composables.
const app = createApp(App);
// Logs with Vue's `info` context rather than white-screening; during startup a render error signals a poisoned blob, so
// self-heal turns it into a wipe + reload.
app.config.errorHandler = (err, _instance, info) => {
    console.error(`[vue] ${info}:`, err);
    // Durable record for whoever actually hit it, not just whoever's watching; `info` carries the diagnosis.
    const { message, fields } = describeError(err);
    reportClient(`vue.${info.replace(/\s+/g, `-`)}`, message, { fields });
    // A render that threw because this tab now runs two builds at once (a view loaded after the dev server re-bundled
    // its dependencies, against the new bundle) left that view blank, and nothing in the view can repair it: the one
    // reload onto this page that a dead chunk gets (loadChunk) is the fix here too.
    // Once per page, as there: a second one on the same page is left to the paths below.
    if (isStaleChunkError(err) && recoverStaleChunk()) {
        return;
    }
    reportStartupError(err);
};
// Dev-only and idle until armed from the console; `import.meta.env.DEV` is compile-time, so the hook and the module
// behind it leave a production build entirely. So do the WebMCP tools an agent's browser calls (shell/agentDevTools.ts),
// imported rather than bundled so nothing of them reaches a production chunk.
if (import.meta.env.DEV) {
    // Before the mount, so the kit's controls mounted with the first screen register too (editor_controls, editor_act).
    armAgentControls();
    const render = installRenderTrace(app);
    void import("./shell/agentDevTools").then(({ installAgentDevTools }) => installAgentDevTools(render));
}
// Before the first navigation: the shell's chunks asked for while its guards run, and this load's timeline.
installStartHooks(router);
app.use(router);
// Our own client so requireAuth can hydrate it from IndexedDB (per-user) before any route mounts.
app.use(VueQueryPlugin, { queryClient });
installUi(app);
// Every lazy chunk goes through `loadChunk`; this catches the preload Vite fails for one that doesn't, and keeps an
// outage on app.intentic.dev from triggering pointless reloads into the same cached shell.
installWebChunkRecovery();
installChunkRecovery();
// The app's record answers in a few milliseconds; one that does not within LOCAL_ROSTER_WAIT_MS is drawn when it does.
if (localRoster !== undefined) {
    await Promise.race([localRoster, sleep(LOCAL_ROSTER_WAIT_MS)]);
}
// The work that belongs to no screen, each piece for as long as it says (shell/editorRunners.ts): in the app's context,
// so what it reads finds the router and the query client, and before the mount, as the root's own setup started it.
startEditorRunners(app, router);
app.mount("#app");
markBoot(`mount`);
// A spinner left turning in a window nobody looks at keeps the browser drawing every frame: they rest until somebody does.
installMotionRest();
// The worker that keeps this editor openable while app.intentic.dev is down (public/sw.js), registered once loaded.
installOfflineCopy();
