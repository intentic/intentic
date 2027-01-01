import { z } from "zod";
import { ModelRoleSchema } from "../models/model-roles.js";
import { AgentRunPickSchema } from "./agent-run-pick.js";
import { DownloadOriginSchema } from "./sends.js";

// NATIVE APPS (2026-12-21): programs with a window of their own (Discord, GIMP, LibreOffice, a Windows installer's app),
// installed into a PLACE: this sandbox, or one of the owner's own computers. The Apps view draws each place's installed
// apps as its dock, and its catalog ("Get apps") says, for every listing, how it would run in each place.
//
// Everything here comes from SOURCES, each answering for the places and builds it handles:
// - `debian`: the sandbox's own Linux apps, installed with apt and declared in the environment so a rebuild keeps them.
// - `device`: the owner's computers, through their machine agent (winget on Windows, apt or Flatpak on Linux).
// - an extension declaring `contributes.appSources` (intentic.windows-apps: Windows builds in Wine, Proton or a VM),
//   whose backend answers through `api.apps.serve`.
// - an extension that is an app itself, by a view of the `app` surface (2026-12-28, intentic.video).
// The daemon asks every source and merges their answers into one AppsState (GET /apps). A listing is one id across
// sources ("discord" from the Linux catalog and from the Windows catalog is one listing), so a source names a listing by
// that shared id and the first source's words win.

// --- Places ---

// `sandbox`, or `device:<id>` for one of the owner's computers (hosts.ts device ids).
export const APP_PLACE_PATTERN = /^(?:sandbox|device:[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
export const AppPlaceSchema = z.string().regex(APP_PLACE_PATTERN);
export type AppPlace = z.infer<typeof AppPlaceSchema>;
export const SANDBOX_PLACE: AppPlace = "sandbox";
export const devicePlace = (deviceId: string): AppPlace => `device:${deviceId}`;
export const deviceOfPlace = (place: AppPlace): string | undefined => (place.startsWith("device:") ? place.slice("device:".length) : undefined);

export const AppOsSchema = z.enum(["linux", "windows", "macos"]);
export type AppOs = z.infer<typeof AppOsSchema>;

// Why a computer cannot take an install or an open now, as the Apps view's lanes already word it (features/run).
export const AppPlaceBlockSchema = z.enum(["offline", "agentTooOld", "switchOff"]);
export type AppPlaceBlock = z.infer<typeof AppPlaceBlockSchema>;

// The kind of file an installer or a package is, by its ending: ".exe", ".deb".
export const AppFileTypeSchema = z.string().regex(/^\.[a-z0-9]{1,16}$/);

export const AppPlaceInfoSchema = z.object({
    place: AppPlaceSchema,
    // "Sandbox", or the computer's own name.
    label: z.string().min(1),
    os: AppOsSchema,
    online: z.boolean(),
    // Set while it cannot take a press: asleep, a machine agent without app support, or its "Run programs" switch off.
    block: AppPlaceBlockSchema.optional(),
    // The kinds of installer this computer runs itself, lowercase with the dot: [".exe", ".msi"] on Windows. Absent for the
    // sandbox, whose sources say theirs, and for a computer whose agent takes none.
    files: z.array(AppFileTypeSchema).optional(),
});
export type AppPlaceInfo = z.infer<typeof AppPlaceInfoSchema>;

// --- Listings: what the catalog knows about an app, wherever it would run ---

// A listing's id, shared across sources: lowercase, the app's common name (`discord`, `libreoffice`, `notepad-plus-plus`).
export const APP_LISTING_ID_PATTERN = /^[a-z0-9][a-z0-9.+-]{0,63}$/;
export const AppListingIdSchema = z.string().regex(APP_LISTING_ID_PATTERN);

export const AppBuildSchema = z.enum(["linux", "windows", "macos"]);
export type AppBuild = z.infer<typeof AppBuildSchema>;

// The catalog's shelves, in the order Get apps draws them.
export const AppCategorySchema = z.enum(["chat", "office", "design", "media", "tools", "games", "other"]);
export type AppCategory = z.infer<typeof AppCategorySchema>;

// An app's mark: a simple-icons slug drawn white on its brand colour, or an image of its own (a data: URL a desktop entry
// or an installer's icon gave), or neither, when the tile draws the name's first letter on the colour.
export const AppMarkSchema = z.object({
    slug: z
        .string()
        .regex(/^[a-z0-9]+$/)
        .optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    // A data: URL (PNG or SVG). Wins over the slug where both are set.
    image: z
        .string()
        .regex(/^data:image\/(?:png|svg\+xml);base64,/)
        .optional(),
    // Draw the slug dark rather than white: a mark whose colour is too light for white (Notepad++'s green).
    dark: z.boolean().optional(),
});
export type AppMark = z.infer<typeof AppMarkSchema>;

// The package ids an app has under each package manager, so a source can install it where that manager runs: the
// Linux catalog knows GIMP's winget id too, and a Windows computer gets GIMP from winget. Merged across sources.
export const AppPackagesSchema = z.object({
    debian: z.string().optional(),
    flatpak: z.string().optional(),
    winget: z.string().optional(),
    brew: z.string().optional(),
});
export type AppPackages = z.infer<typeof AppPackagesSchema>;

export const AppListingSchema = z.object({
    id: AppListingIdSchema,
    name: z.string().min(1),
    // What it is, in a few words: "Voice, video and text chat".
    summary: z.string().min(1).max(80),
    category: AppCategorySchema,
    publisher: z.string().optional(),
    homepage: z.url({ protocol: /^https$/ }).optional(),
    mark: AppMarkSchema,
    // Which builds exist, whether or not any place here can take one.
    builds: z.array(AppBuildSchema).min(1),
    packages: AppPackagesSchema.default({}),
});
export type AppListing = z.infer<typeof AppListingSchema>;

// --- Fits: how a listing would run in one place, from one source ---

// The windows-apps extension's levels (its verdict.ts), for every source: what a run on this kind of place showed, or
// that nothing can start here until the block is lifted.
export const AppVerdictSchema = z.enum(["works", "issues", "untested", "blocked"]);
export type AppVerdict = z.infer<typeof AppVerdictSchema>;

// The one press that lifts a block, said by the source that knows it.
export const AppLiftSchema = z.discriminatedUnion("kind", [
    // Approve the source's image layer and rebuild: Windows support (Wine) before a Windows build runs in the sandbox.
    z.object({
        kind: z.literal("environment"),
        // What it adds, in the owner's words: "Wine and its runtimes, 2.5 GB".
        adds: z.string().min(1),
    }),
    // Lend this sandbox a GPU or KVM from a computer of the owner's, or connect Docker: a capabilities card.
    z.object({ kind: z.literal("capability"), what: z.enum(["gpu", "kvm", "docker"]) }),
]);
export type AppLift = z.infer<typeof AppLiftSchema>;

// One checked behaviour, drawn as a tick, a cross or a question mark: "Text chat" works, "Screen share" broken.
export const AppFactSchema = z.object({
    label: z.string().min(1).max(40),
    state: z.enum(["works", "broken", "untested"]),
});
export type AppFact = z.infer<typeof AppFactSchema>;

// An app source's id: `debian` and `device` are the daemon's own; an extension's is its `publisher.name`.
export const APP_SOURCE_PATTERN = /^(?:debian|device|[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*)$/;
export const AppSourceIdSchema = z.string().regex(APP_SOURCE_PATTERN);
export type AppSourceId = z.infer<typeof AppSourceIdSchema>;

export const AppFitSchema = z.object({
    listing: AppListingIdSchema,
    place: AppPlaceSchema,
    source: AppSourceIdSchema,
    build: AppBuildSchema,
    // How it would run there, as the place's row says it: "Debian package", "Windows build, in Wine", "winget".
    how: z.string().min(1).max(80),
    verdict: AppVerdictSchema,
    // The issue or the block in one sentence; absent when it simply works or nobody tried.
    note: z.string().max(200).optional(),
    lift: AppLiftSchema.optional(),
    facts: z.array(AppFactSchema).max(8).default([]),
    downloadBytes: z.number().int().nonnegative().optional(),
    // The run that set the verdict: when, and on what ("Wine 12.0", "Debian trixie").
    checked: z.object({ at: z.string().min(1), on: z.string().min(1) }).optional(),
    // What it looked like in that run: https or data: image URLs, at most four.
    shots: z.array(z.string()).max(4).default([]),
    // The source's pick where it offers this listing in this place more than once (a Linux build and a Windows build in
    // the sandbox): the row shows the recommended one and offers the rest in its picker.
    recommended: z.boolean().default(true),
    // Set only for a package from Debian's own archive that nobody tried here. `version` is the one apt would install,
    // or the one installed. No run, no pictures: `how` still says "Debian package" for a client that does not know this.
    archive: z.object({ version: z.string().min(1).max(80).optional() }).optional(),
});
export type AppFit = z.infer<typeof AppFitSchema>;

// A search of Debian's archive (GET /apps/archive). It is not part of GET /apps: that one is read again every moment
// while an install runs, and the archive is thousands of apps.
export const ARCHIVE_PAGE_SIZE = 40;
export const ArchiveQuerySchema = z.object({
    // Offset into the same ranked search. An id lookup always returns just that app.
    offset: z.coerce.number().int().nonnegative().optional(),
    // Words to find. Under two characters, the archive is not searched.
    q: z.string().max(80).optional(),
    // One app, for its page opened without a search. Wins over `q`.
    id: AppListingIdSchema.optional(),
    // The reader's language, `de` or `de-DE`. Names fall back to Debian's own wording.
    lang: z
        .string()
        .regex(/^[a-z]{2}(?:-[A-Za-z]{2})?$/)
        .optional(),
});
export type ArchiveQuery = z.infer<typeof ArchiveQuerySchema>;

export const ArchiveHitSchema = z.object({
    listing: AppListingSchema,
    fit: AppFitSchema,
});
export type ArchiveHit = z.infer<typeof ArchiveHitSchema>;
// Why Debian's list was not searched. Absent when `hits` is the answer, including a search that found nothing.
export const ArchiveProblemSchema = z.enum(["offline", "signature", "unread"]);
export type ArchiveProblem = z.infer<typeof ArchiveProblemSchema>;
export const ArchiveAnswerSchema = z.object({
    hits: z.array(ArchiveHitSchema).max(ARCHIVE_PAGE_SIZE),
    // All matches before paging. Absent on older daemons, failures and single-app lookups.
    total: z.number().int().nonnegative().optional(),
    // `offline`: the network did not answer. `signature`: the signed list did not check out. `unread`: it could not be read.
    problem: ArchiveProblemSchema.optional(),
});
export type ArchiveAnswer = z.infer<typeof ArchiveAnswerSchema>;

// --- Installed apps ---

// Where pressing it opens its window: a Browsers tab of the sandbox desktop, a window of its own on the screen of the
// computer the sandbox runs on (Intentic OS, or a Windows PC through WSLg; desktop/on-screen.ts), or the screen of the
// owner's computer it is installed on.
export const AppOpensSchema = z.enum(["browsers", "screen", "device"]);
export type AppOpens = z.infer<typeof AppOpensSchema>;

// The view an app of an extension's is, by its id: the page of the editor's it has in place of a window. Optional wherever
// it is said, and such an app opens in "browsers", which an editor from before 2026-12-28 takes it for.
export const AppViewSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

// An installed app's key: `<source>:<its id in that source>`, stable for as long as it stays installed.
export const APP_KEY_PATTERN = /^(?:debian|device|[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*):[A-Za-z0-9][A-Za-z0-9._@:+-]{0,199}$/;
export const AppKeySchema = z.string().regex(APP_KEY_PATTERN);

// One of an installed app's own commands (2026-12-28): what a launcher lists under its icon, each of which opens something of
// the app ("New private window", "Write new message"). A press on one is an open with it (AppOpenSchema `command`), and
// Intentic Browser has them on its bar while the app is in front. The label is the app's own, as its name is.
export const AppCommandSchema = z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "lowercase letters, digits and -"),
    label: z.string().min(1).max(60),
});
export type AppCommand = z.infer<typeof AppCommandSchema>;
// As many as that bar takes of one page.
export const MOST_APP_COMMANDS = 12;

export const InstalledAppSchema = z.object({
    key: AppKeySchema,
    place: AppPlaceSchema,
    source: AppSourceIdSchema,
    // The listing it was installed from; absent for an app the catalog does not know (a file, an agent's install).
    listing: AppListingIdSchema.optional(),
    build: AppBuildSchema,
    name: z.string().min(1),
    mark: AppMarkSchema,
    running: z.boolean(),
    opens: AppOpensSchema,
    // It is a view of an extension's and has no window.
    view: AppViewSchema.optional(),
    version: z.string().optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
    // Its last open failed, in a sentence: the dock marks it and the peek offers a fix.
    problem: z.string().max(300).optional(),
    // The source can take it out (an app the base image brought, or a computer's system app, cannot be).
    removable: z.boolean(),
    // The source can quit it while it runs (POST /apps/stop). Absent from a source, or a daemon, that cannot.
    stoppable: z.boolean().optional(),
    // Absent where it has none, or its source or daemon does not say.
    commands: z.array(AppCommandSchema).max(MOST_APP_COMMANDS).optional(),
});
export type InstalledApp = z.infer<typeof InstalledAppSchema>;

// --- Jobs: an install or a removal under way ---

export const AppJobPhaseSchema = z.enum([
    "queued",
    "download", // fetching the package or installer; `progress` counts bytes
    "setup", // making the place ready for it first: a Wine prefix, a runtime
    "install", // the package manager or installer is running
    "waiting", // the installer asks a person something: `window` is the window to answer in
    "done",
    "failed", // `error` says why
    "cancelled",
]);
export type AppJobPhase = z.infer<typeof AppJobPhaseSchema>;

// A job's id, unique within its source.
export const AppJobIdSchema = z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const AppJobSchema = z.object({
    id: AppJobIdSchema,
    op: z.enum(["install", "remove"]),
    place: AppPlaceSchema,
    source: AppSourceIdSchema,
    listing: AppListingIdSchema.optional(),
    // The installed app it makes or removes, once the source knows its key.
    key: AppKeySchema.optional(),
    name: z.string().min(1),
    mark: AppMarkSchema,
    phase: AppJobPhaseSchema,
    progress: z.object({ done: z.number().nonnegative(), total: z.number().positive().optional() }).optional(),
    // What it is doing now, in a few words, when the phase alone does not say: "Running Discord's installer".
    detail: z.string().max(120).optional(),
    // While `waiting`: the sandbox desktop window the person answers in (system.desktop window id), or a sentence saying
    // where on a computer ("A prompt on ada-pc's screen").
    window: z.string().max(200).optional(),
    error: z.string().max(500).optional(),
    // The source can start an agent on a failed job with its log (POST /apps/fix).
    fixable: z.boolean().default(false),
    // The file it installs from, as the press named it, so wherever that file is shown its install is too.
    file: z.string().optional(),
    startedAt: z.string(),
    updatedAt: z.string(),
});
export type AppJob = z.infer<typeof AppJobSchema>;
export type AppJobIn = z.input<typeof AppJobSchema>;

// --- Sources ---

export const AppSourceStatusSchema = z.object({
    source: AppSourceIdSchema,
    // How the catalog names what it brings: "Linux apps", "Windows apps", "Your computers".
    label: z.string().min(1),
    // The file types `POST /apps/install-file` hands it, lowercase with the dot: [".deb"], [".exe", ".msi", ".zip"].
    files: z.array(z.string().regex(/^\.[a-z0-9]{1,8}$/)).default([]),
    // The model job an agent on one of its failures runs as, so the button that starts one says that job's model; absent
    // is the sandbox's own (`workflow-fix`).
    fixJob: ModelRoleSchema.optional(),
    // Why it did not answer this time, its last answer standing (it failed, timed out, or an extension's backend is not running); absent when
    // it answered. The view keeps the rest and says this one line.
    problem: z.string().max(300).optional(),
});
export type AppSourceStatus = z.infer<typeof AppSourceStatusSchema>;

// What one source answers when asked for its state; the daemon merges these into AppsState.
export const AppSourceAnswerSchema = z.object({
    listings: z.array(AppListingSchema).default([]),
    fits: z.array(AppFitSchema).default([]),
    installed: z.array(InstalledAppSchema).default([]),
    jobs: z.array(AppJobSchema).default([]),
});
export type AppSourceAnswer = z.infer<typeof AppSourceAnswerSchema>;
// The same as a source may write it, before parsing fills in the defaults: what an extension's handler returns.
export type AppSourceAnswerIn = z.input<typeof AppSourceAnswerSchema>;

// GET /apps: everything the Apps view's docks and Get apps draw, in one read. Pushed through the `apps` runtime domain
// whenever an install moves or an app starts or stops.
export const AppsStateSchema = z.object({
    places: z.array(AppPlaceInfoSchema),
    listings: z.array(AppListingSchema),
    fits: z.array(AppFitSchema),
    installed: z.array(InstalledAppSchema),
    jobs: z.array(AppJobSchema),
    sources: z.array(AppSourceStatusSchema),
});
export type AppsState = z.infer<typeof AppsStateSchema>;

// --- Requests ---

export const AppInstallSchema = z.object({
    listing: AppListingIdSchema,
    place: AppPlaceSchema,
    source: AppSourceIdSchema,
    build: AppBuildSchema,
});
export type AppInstall = z.infer<typeof AppInstallSchema>;

// A file already in the workspace (downloaded, uploaded through the view), relative to the workspace root; or one in the
// Downloads of the PC this sandbox came with, by the id GET /downloads lists it under (`pc:<when>/<name>`).
const AppFilePathSchema = z
    .string()
    .min(1)
    .max(1000)
    .refine((path) => !path.startsWith("/") && !path.split("/").includes(".."), "a path inside the workspace");

export const AppInstallFileSchema = z.object({
    place: AppPlaceSchema,
    path: AppFilePathSchema,
    // Yes to what GET /apps/file said has to be added to the sandbox first (`support`). Without it such an install is refused.
    support: z.boolean().optional(),
});
export type AppInstallFile = z.infer<typeof AppInstallFileSchema>;

export const AppFileInputSchema = z.object({ path: AppFilePathSchema });
export type AppFileInput = z.infer<typeof AppFileInputSchema>;

// What a downloaded installer or package is (GET /apps/file), for the sheet a press on it opens. Its name, maker, version
// and picture are what the file says of itself, which nobody checked; where it came from is what this sandbox wrote down.
export const AppFileSchema = z.object({
    // Its own name on disk, and how long it is.
    file: z.string().min(1),
    size: z.number().int().nonnegative(),
    name: z.string().min(1).max(120),
    publisher: z.string().max(120).optional(),
    version: z.string().max(60).optional(),
    mark: AppMarkSchema,
    build: AppBuildSchema,
    from: DownloadOriginSchema.optional(),
    // The catalog's listing of what seems to be the same app: the better version where one runs here.
    listing: AppListingIdSchema.optional(),
    // Why no place could install it, in a sentence: it is for other processors, or it is not what its ending says.
    problem: z.string().max(300).optional(),
    // What this sandbox lacks for it, and adds first when the install is asked for with `support`: how much that is, where
    // there is something to fetch, and whether the sandbox restarts for it.
    support: z.object({ what: z.enum(["windows"]), bytes: z.number().int().positive().optional(), restarts: z.boolean() }).optional(),
});
export type AppFile = z.infer<typeof AppFileSchema>;

export const AppKeyInputSchema = z.object({ key: AppKeySchema });
export type AppKeyInput = z.infer<typeof AppKeyInputSchema>;

export const AppOpenSchema = z.object({
    key: AppKeySchema,
    // The sandbox desktop, or the screen of the computer the sandbox runs on; absent: that screen when this sandbox may
    // draw there and the app can, else the desktop. The editor says "desktop" for a reader who is not at that computer.
    // Ignored for a computer's app, which opens on that computer.
    where: z.enum(["desktop", "screen"]).optional(),
    // One of its commands, to start it with; absent: the app itself.
    command: AppCommandSchema.shape.id.optional(),
});
export type AppOpen = z.infer<typeof AppOpenSchema>;

export const AppOpenedSchema = z.object({
    opens: AppOpensSchema,
    // On the sandbox desktop: the id of its window (system.desktop windows) once one appeared, for the Browsers tab the
    // editor opens on it. Absent when the window had not appeared by the time the open answered.
    window: z.string().optional(),
    // What to draw in its place, for an app that is a view.
    view: AppViewSchema.optional(),
});
export type AppOpened = z.infer<typeof AppOpenedSchema>;

// End its programs outright, whatever it holds unsaved. Absent: ask it to close, as its window's own close button does.
const StopForceSchema = z.boolean().optional();
export const AppStopKeySchema = z.object({ key: AppKeySchema, force: StopForceSchema });
export type AppStopKey = z.infer<typeof AppStopKeySchema>;
// A window on the sandbox desktop by its id (system.desktop windows), whose app is quit: what an app's Browsers tab
// knows, and the one way to quit a program an agent started that no source lists.
export const AppStopWindowSchema = z.object({ window: z.string().regex(/^0x[0-9a-fA-F]{1,16}$/), force: StopForceSchema });
export type AppStopWindow = z.infer<typeof AppStopWindowSchema>;
export const AppStopSchema = z.union([AppStopKeySchema, AppStopWindowSchema]);
export type AppStop = z.infer<typeof AppStopSchema>;

export const AppStoppedSchema = z.object({
    // Still running once the ask was made: it asks its user something first (unsaved work), or it could not be asked.
    running: z.boolean(),
    // The window it asks that in, on the sandbox desktop.
    window: z.string().optional(),
});
export type AppStopped = z.infer<typeof AppStoppedSchema>;

export const AppJobInputSchema = z.object({ id: AppJobIdSchema, source: AppSourceIdSchema });
export type AppJobInput = z.infer<typeof AppJobInputSchema>;

export const AppLiftInputSchema = z.object({ source: AppSourceIdSchema, place: AppPlaceSchema, lift: AppLiftSchema });
export type AppLiftInput = z.infer<typeof AppLiftInputSchema>;

// What a lift started: a proposal or a capability request waiting on the owner's card, by its need id.
export const AppLiftedSchema = z.object({ need: z.string().optional() });
export type AppLifted = z.infer<typeof AppLiftedSchema>;

// Start an agent on a failed job, or on an installed app whose last open failed.
// What its run button was pressed with, as every press on a problem says it (protocol/raw/extension-problems.ts).
const AppFixPressSchema = z.object({
    pick: AgentRunPickSchema,
    sendAt: z.number().int().positive().optional(),
    sendAtReopen: z.boolean().optional(),
});
export type AppFixPress = z.infer<typeof AppFixPressSchema>;
export const AppFixInputSchema = z.union([AppFixPressSchema.extend({ job: AppJobInputSchema }), AppFixPressSchema.extend({ key: AppKeySchema })]);
export type AppFixInput = z.infer<typeof AppFixInputSchema>;

export const AppFixStartedSchema = z.object({ conversation: z.string().min(1) });
export type AppFixStarted = z.infer<typeof AppFixStartedSchema>;

// --- The extension door ---

// One operation an extension's backend serves for its `appSources` declaration (`api.apps.serve`), as the daemon calls
// it through the backend host's `POST /apps/<installId>` door, the op named in the body. Both ends parse with these.
export const ExtensionAppsOpSchema = z.enum(["state", "install", "installFile", "open", "stop", "remove", "cancel", "lift", "fix"]);
export type ExtensionAppsOp = z.infer<typeof ExtensionAppsOpSchema>;

export const ExtensionAppsRequestSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("state"), places: z.array(AppPlaceInfoSchema) }),
    z.object({ op: z.literal("install"), input: AppInstallSchema }),
    z.object({ op: z.literal("installFile"), input: AppInstallFileSchema }),
    z.object({ op: z.literal("open"), input: AppOpenSchema }),
    z.object({ op: z.literal("stop"), input: AppStopKeySchema }),
    z.object({ op: z.literal("remove"), input: AppKeyInputSchema }),
    z.object({ op: z.literal("cancel"), input: AppJobInputSchema }),
    z.object({ op: z.literal("lift"), input: AppLiftInputSchema }),
    z.object({ op: z.literal("fix"), input: AppFixInputSchema }),
]);
export type ExtensionAppsRequest = z.infer<typeof ExtensionAppsRequestSchema>;

// Each op's answer; a refusal is `{ error }` in the owner's words, which the route returns as its error.
export const ExtensionAppsAnswerSchema = z.union([
    z.object({ state: AppSourceAnswerSchema }),
    z.object({ job: AppJobSchema }),
    z.object({ opened: AppOpenedSchema }),
    z.object({ stopped: AppStoppedSchema }),
    z.object({ lifted: AppLiftedSchema }),
    z.object({ fix: AppFixStartedSchema }),
    z.object({ ok: z.literal(true) }),
    z.object({ error: z.string().min(1).max(500) }),
]);
export type ExtensionAppsAnswer = z.infer<typeof ExtensionAppsAnswerSchema>;
export type ExtensionAppsAnswerIn = z.input<typeof ExtensionAppsAnswerSchema>;
