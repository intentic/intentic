import type { ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import { clipTitle, fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import type {
    ArchiveAnswer,
    ArchiveQuery,
    AppFit,
    AppFixInput,
    AppFixStarted,
    AppInstall,
    AppInstallFile,
    AppJob,
    AppJobInput,
    AppKeyInput,
    AppLifted,
    AppListing,
    AppLiftInput,
    AppOpen,
    AppOpened,
    AppPlaceInfo,
    AppSourceAnswer,
    AppSourceId,
    AppStopKey,
    AppStopped,
} from "@intentic/sandbox-contract/schemas/native-apps";

// ONE SOURCE OF NATIVE APPS (schemas/native-apps.ts): the daemon's own Linux apps (`debian`), the owner's computers
// (`device`), and each extension declaring `contributes.appSources`. native-apps.ts asks every source for its state and
// merges the answers into GET /apps; a press goes to the source that offered what it names (a fit's or an installed
// app's `source`). A source answers only for the places and builds it handles and leaves the rest out.

/** Puts an agent on a failure, or answers with the one already on it, as whoever pressed Fix. */
export type FixStarter = (failure: ExtensionProblem) => Promise<AppFixStarted>;

/** Whoever pressed, as the assertion one extension's backend takes for them (caller-assertion.ts). */
export type PresserFor = (extension: string) => Promise<string>;

/** A failed app as a problem an agent is put on. `subject` names what failed and where, so a second press on the same
 *  one continues the attempt it has, told how it stands now. */
export const appFailure = (subject: string, title: string, brief: string): ExtensionProblem => ({
    id: `app-fix-${fnvDigest(subject)}`,
    title: clipTitle(title),
    brief,
    nudge: `It is still not fixed, and the owner pressed Fix again. This is how it stands now:\n\n${brief}`,
});

/** What a source installing from a file is handed beside the request (files/file-installs.ts), and how it says where it is
 *  before it has a job of its own to answer with. */
export interface FileInstalling {
    // The file itself, wherever it is, and what its app is called.
    readonly file: string;
    readonly name: string;
    readonly listing?: string | undefined;
    readonly say: (step: Pick<AppJob, "phase" | "progress" | "detail">) => void;
    // Aborted by a cancel that comes before the source answered.
    readonly signal: AbortSignal;
}

export interface AppSource {
    readonly id: AppSourceId;
    // How the catalog names what it brings: "Linux apps", "Windows apps", "Your computers".
    readonly label: string;
    // The model job its own agents on a failure run as, where it starts them itself (an extension); absent, the sandbox's
    // own Fix job starts them.
    readonly fixJob?: string | undefined;
    // The file types it installs from (`POST /apps/install-file`), lowercase with the dot.
    readonly files: readonly string[];
    // The places it adds beside the sandbox: the owner's computers, from the device source alone.
    places?(): Promise<readonly AppPlaceInfo[]>;
    // What it offers and has, for these places (the sandbox and every computer).
    state(places: readonly AppPlaceInfo[]): Promise<AppSourceAnswer>;
    // A second pass, after every source's listings are merged: fits for listings other sources described, from the
    // package ids they carry (the device source installs GIMP on a Windows computer from the Linux catalog's winget id).
    fitsFor?(listings: readonly AppListing[], places: readonly AppPlaceInfo[]): Promise<readonly AppFit[]>;
    install(input: AppInstall): Promise<AppJob>;
    installFile?(input: AppInstallFile, installing: FileInstalling): Promise<AppJob>;
    open(input: AppOpen): Promise<AppOpened>;
    // Quits a running app: asks it to close, or with `force` ends it. Absent: the source quits none, and lists none as
    // `stoppable`.
    stop?(input: AppStopKey): Promise<AppStopped>;
    remove(input: AppKeyInput): Promise<AppJob>;
    cancel(input: AppJobInput): Promise<void>;
    lift?(input: AppLiftInput): Promise<AppLifted>;
    // An agent on a failure. The daemon's own sources describe it to `start`; an extension starts its own, as `presser`.
    fix?(input: AppFixInput, start: FixStarter, presser: PresserFor): Promise<AppFixStarted>;
    // Debian's other apps (GET /apps/archive). Absent on every source but `debian`.
    archive?(input: ArchiveQuery): Promise<ArchiveAnswer>;
}

// Why a press was refused, in the owner's words; the routes answer it with the kind's status.
export type AppRefusalKind =
    // Nothing by that listing, key or job id in that source.
    | "unknown"
    // Not now: the place is asleep, its switch is off, the sandbox lacks what it needs (`lift` says what would help).
    | "refused"
    // A request no source could take: a file type nobody installs, a build the place cannot run.
    | "invalid"
    // The source tried and it failed (apt, the machine agent, an extension's backend).
    | "failed";

export class AppRefusal extends Error {
    constructor(
        readonly kind: AppRefusalKind,
        message: string,
    ) {
        super(message);
        this.name = "AppRefusal";
    }
}
