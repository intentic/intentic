import type { ExtensionHealth } from "@intentic/extension-api";
import type { ExtensionDeclaredReach } from "@intentic/extension-manifest";
import type { Home, Placement, Since } from "./threads/thread-host.js";
import type { HostedProgram } from "./threads/thread-wire.js";

// The daemon-to-backend-host contract: one JSON value passed via env, not argv (world-readable on /proc).

export const BACKEND_CONFIG_ENV = "INTENTIC_BACKEND_CONFIG";

// Marks a request as daemon-proxied; the host rejects all else, loopback is shared in the container.
export const BACKEND_HOST_HEADER = "x-intentic-backend";

// Carries the card a door request is for, `{ id, config }` as base64url JSON: the settings the daemon resolved (secrets
// included), so an endpoint serving a card's tools need not read them back. Only the daemon's MCP door sets it; every
// other way in has it stripped.
export const BACKEND_CARD_HEADER = "x-intentic-card";

export interface BackendHostExtension {
    // Routing handle: the /x/<id> namespace segment (ExtensionSummary.id).
    readonly id: string;
    // `dir` is the absolute checkout root; `server` is its checkout-relative server bundle path.
    readonly dir: string;
    readonly server: string;
    // The bundle's content digest: what tells a reload which extensions changed, and the query that makes Node import the
    // new code rather than the module it already cached under the same path.
    readonly bundle: string;
    // Its own directories (extensions/runtime/extension-state.ts), created before the host is told about them.
    readonly stateDir: string;
    readonly cacheDir: string;
    // Minted token api.daemon presents; scoped by the daemon to permissions.daemon.
    readonly daemonToken: string;
    // The manifest's permissions.daemon, the same list the token is scoped to: api.daemon.rpc refuses outside it before
    // sending, while the daemon's grant stays what enforces it.
    readonly daemonPermissions: readonly string[];
    // The rest of its manifest's `permissions` (events, work, exec, fires): what its runtime asks for on the event stream
    // and refuses undeclared, and the fire handlers it may register.
    readonly declared: ExtensionDeclaredReach;
    // (2026-11-26) The ids of the watch kinds its manifest declares (`contributes.watchKinds`): the checks it may serve.
    readonly watchKinds: readonly string[];
    // (2026-12-21) Whether its manifest declares an app source (`contributes.appSources`): whether it may serve the Apps
    // view (`api.apps.serve`). Absent: it does not.
    readonly appSource?: boolean | undefined;
}

// What decides that a backend changed: everything it is handed at activation and the code it runs. The supervisor asks it
// whether a running host needs telling, the host which backends to replace, so a field one missed would leave a backend
// running on what it was handed before. The whole object, so a new field is in it by itself; its token never moves it,
// minted once per daemon.
export const activationKeyOf = (extension: BackendHostExtension): string =>
    JSON.stringify({ ...extension, daemonPermissions: [...extension.daemonPermissions].toSorted(), appSource: extension.appSource === true });

// (2026-12-31) What the rebuilt host (threads/) is told besides, and today's never reads: whose code did not come with the
// image, what is remembered of those that failed the others, and the declared processes it runs as well.
export interface ThreadsWanted {
    readonly outside: readonly string[];
    readonly placed: Readonly<Record<string, Placement>>;
    readonly processes: readonly HostedProcess[];
}

export interface HostedProcess {
    // Its service key (processes/service-processes.ts), and the file its output goes on.
    readonly key: string;
    readonly log: string;
    readonly outside: boolean;
    // Moves with every start the daemon asked for: the same program again is a new one to start.
    readonly run: number;
    readonly program: HostedProgram;
}

export interface HostedProcessStatus {
    readonly key: string;
    readonly state: "starting" | "running" | "error";
    readonly detail?: string;
    // `process` is the daemon's to start, from the manifest's command: its code may not run on a thread.
    readonly runsIn: Home;
    readonly movedOut?: Since;
    readonly off?: Since;
    readonly restarts: number;
    readonly since: number;
}

export interface BackendDeviceConfig {
    // Loopback port the host serves on, zero for the OS to choose at bind time.
    readonly port: number;
    readonly hostToken: string;
    // Daemon's own loopback origin, used for api.daemon.
    readonly daemonUrl: string;
    readonly workspaceRoot: string;
    // Host's @intentic/extension-api version, reported as api.apiVersion.
    readonly apiVersion: string;
    readonly extensions: readonly BackendHostExtension[];
    readonly threads?: ThreadsWanted;
}

// One extension's activation outcome; reported on the host's /health and folded into GET /extensions rows.
export interface BackendExtensionStatus {
    readonly id: string;
    readonly state: "starting" | "running" | "error";
    readonly detail?: string;
    // (2026-12-31) Where the rebuilt host runs it, why it left the shared thread once it did, why it is switched off after
    // failing on its own as well, and the errors of its own it never caught.
    readonly runsIn?: Home;
    readonly movedOut?: Since;
    readonly off?: Since;
    readonly strays?: { readonly count: number; readonly at: number; readonly message: string };
    // Whether a change to it alone can be made in place (its activation handed back a `deactivate`); otherwise only a
    // restart of the whole host replaces its code.
    readonly reloadable?: boolean;
    // Its own account of itself (`ServerActivation.health`), as of the supervisor's last sweep; absent while it has said
    // nothing but `ok`, and before the first sweep reads it.
    readonly health?: ExtensionHealth;
}

export interface BackendHealth {
    readonly ok: true;
    readonly extensions: readonly BackendExtensionStatus[];
    readonly processes?: readonly HostedProcessStatus[];
}

// What the rebuilt host sends over its IPC channel at every change, after the port it listens on.
export interface HostPush {
    readonly health: BackendHealth;
    // Whether any of its threads got as far as serving: until then, what goes wrong is the host and no extension.
    readonly able: boolean;
}

// The host's in-place reload: the whole set it should run now. It answers the new statuses, or 409 when an extension
// that would change cannot be let go of in place, which the supervisor answers with a restart.
export interface BackendReload {
    readonly extensions: readonly BackendHostExtension[];
    readonly threads?: ThreadsWanted;
}
