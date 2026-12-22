import type {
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

export interface AppSource {
    readonly id: AppSourceId;
    // How the catalog names what it brings: "Linux apps", "Windows apps", "Your computers".
    readonly label: string;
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
    installFile?(input: AppInstallFile): Promise<AppJob>;
    open(input: AppOpen): Promise<AppOpened>;
    // Quits a running app: asks it to close, or with `force` ends it. Absent: the source quits none, and lists none as
    // `stoppable`.
    stop?(input: AppStopKey): Promise<AppStopped>;
    remove(input: AppKeyInput): Promise<AppJob>;
    cancel(input: AppJobInput): Promise<void>;
    lift?(input: AppLiftInput): Promise<AppLifted>;
    fix?(input: AppFixInput): Promise<AppFixStarted>;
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
