import { errnoCode, errorMessage } from "@intentic/base/errors";
import { extensionIdOf } from "@intentic/extension-manifest";
import { EXTENSION_CALLER_HEADER } from "@intentic/sandbox-contract/extension-protocol";
import {
    type AppFixStarted,
    type AppJob,
    type AppLifted,
    type AppOpened,
    type AppSourceAnswer,
    type AppStopped,
    type ExtensionAppsAnswer,
    ExtensionAppsAnswerSchema,
    type ExtensionAppsRequest,
    ExtensionAppsRequestSchema,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { installedExtensions, type InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { agentDesktop, desktopAvailable } from "../../desktop/agent-desktop.js";
import { BACKEND_HOST_HEADER } from "../../extensions/backend/backend-host-config.js";
import { backendDown } from "../../extensions/backend/extension-mcp.js";
import { opt } from "../../opt.js";
import { AppRefusal, type AppSource } from "../source.js";

// ONE APP SOURCE PER ENABLED EXTENSION DECLARING `contributes.appSources` (2026-12-21), each answered by that
// extension's backend through the backend host's `POST /apps/<installId>` door (`api.apps.serve`, extension-api apps.ts),
// the way a watch kind's check reaches its backend (automations/watch/contributed-check.ts). Its id is the extension's
// (`intentic.windows-apps`), which its fits, apps and jobs carry as their `source`. A backend that is down, slow or
// refuses is a refusal in the owner's words; for a state read, native-apps.ts says it as the source's problem.

// A state read is held to native-apps.ts's own deadline; a press waits longer, since an extension may start a download
// or a Wine prefix before answering with its job.
const STATE_DEADLINE_MS = 8_000;
const PRESS_DEADLINE_MS = 60_000;

type Backend = Pick<Services, "extensionBackend">;

// `presser` is whoever pressed, asserted to this backend: what an agent it starts runs as.
const ask = async (services: Backend, installId: string, label: string, asked: ExtensionAppsRequest, presser?: string): Promise<ExtensionAppsAnswer> => {
    const backend = services.extensionBackend.proxyTarget();
    if (backend === undefined) {
        throw new AppRefusal("failed", `${label} cannot answer now: ${backendDown(services.extensionBackend)}.`);
    }
    const deadline = asked.op === "state" ? STATE_DEADLINE_MS : PRESS_DEADLINE_MS;
    let answered: Response;
    try {
        answered = await fetch(`http://127.0.0.1:${backend.port}/apps/${encodeURIComponent(installId)}`, {
            method: "POST",
            headers: { "content-type": "application/json", [BACKEND_HOST_HEADER]: backend.hostToken, ...opt(EXTENSION_CALLER_HEADER, presser) },
            // The host's door (extensions/backend/backend-host-doors.ts) parses with the same contract schemas.
            body: JSON.stringify(ExtensionAppsRequestSchema.parse(asked)),
            signal: AbortSignal.timeout(deadline),
        });
    } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
            throw new AppRefusal("failed", `${label} did not answer within ${deadline / 1_000} seconds.`);
        }
        const refused = errnoCode(error instanceof Error ? error.cause : undefined) === "ECONNREFUSED";
        throw new AppRefusal("failed", `${label} cannot answer now: ${refused ? "its backend host was not listening" : errorMessage(error)}.`);
    }
    if (!answered.ok) {
        const why = (await answered.text()).slice(0, 300);
        throw new AppRefusal("failed", answered.status === 404 ? `${label} is still starting, or its version does not serve the Apps view.` : `${label} failed: ${why}`);
    }
    // a body that is not JSON is no answer, which is refused just below
    const body: unknown = await answered.json().catch(() => undefined);
    const answer = ExtensionAppsAnswerSchema.safeParse(body).data;
    if (answer === undefined) {
        throw new AppRefusal("failed", `${label} answered something the Apps view cannot read.`);
    }
    if ("error" in answer) {
        throw new AppRefusal("refused", answer.error);
    }
    return answer;
};

const unexpected = (label: string, op: string): AppRefusal => new AppRefusal("failed", `${label} answered "${op}" with something other than what it asks for.`);

// What an extension installs here opens its windows on the sandbox's desktop: a wizard its pages, and Wine a window of its
// own even for an installer that asks nothing. No extension can start it, so it is up before one is asked (2026-12-31: a
// wizard ended with "this sandbox's own desktop is not running" wherever nobody had looked at the desktop yet).
const desktopUp = async (): Promise<void> => {
    if (desktopAvailable()) {
        await agentDesktop();
    }
};

const extensionSource = (services: Backend & Pick<Services, "logger">, installed: Pick<InstalledExtension, "id" | "manifest">, raise: () => Promise<void>): AppSource | undefined => {
    const declared = installed.manifest.contributes?.appSources;
    if (declared === undefined) {
        return undefined;
    }
    const { label } = declared;
    const call = (asked: ExtensionAppsRequest, presser?: string) => ask(services, installed.id, label, asked, presser);
    const job = async (asked: ExtensionAppsRequest): Promise<AppJob> => {
        const answer = await call(asked);
        if (!("job" in answer)) {
            throw unexpected(label, asked.op);
        }
        return answer.job;
    };
    const install = async (asked: Extract<ExtensionAppsRequest, { op: "install" | "installFile" }>): Promise<AppJob> => {
        if (asked.input.place === SANDBOX_PLACE) {
            // on the owner's own screen an install does without it, so what lacks it is the extension's to say
            await raise().catch((error: unknown) => services.logger.warn({ err: error, source: label }, "the desktop did not start for an install"));
        }
        return await job(asked);
    };
    const files = declared.files ?? [];
    // An app source starts agents on nothing but its own failures, so the one job it declares is theirs; of several, none
    // can be told apart and the button falls back to the sandbox's own.
    const [fixJob, ...others] = installed.manifest.contributes?.modelRoles ?? [];
    const source: AppSource = {
        id: extensionIdOf(installed.manifest),
        label,
        fixJob: others.length === 0 ? fixJob?.id : undefined,
        files,
        state: async (places): Promise<AppSourceAnswer> => {
            const answer = await call({ op: "state", places: [...places] });
            if (!("state" in answer)) {
                throw unexpected(label, "state");
            }
            return answer.state;
        },
        install: (input) => install({ op: "install", input }),
        open: async (input): Promise<AppOpened> => {
            const answer = await call({ op: "open", input });
            if (!("opened" in answer)) {
                throw unexpected(label, "open");
            }
            return answer.opened;
        },
        stop: async (input): Promise<AppStopped> => {
            const answer = await call({ op: "stop", input });
            if (!("stopped" in answer)) {
                throw unexpected(label, "stop");
            }
            return answer.stopped;
        },
        remove: (input) => job({ op: "remove", input }),
        cancel: async (input) => {
            const answer = await call({ op: "cancel", input });
            if (!("ok" in answer)) {
                throw unexpected(label, "cancel");
            }
        },
        lift: async (input): Promise<AppLifted> => {
            const answer = await call({ op: "lift", input });
            if (!("lifted" in answer)) {
                throw unexpected(label, "lift");
            }
            return answer.lifted;
        },
        fix: async (input, _start, presser): Promise<AppFixStarted> => {
            const answer = await call({ op: "fix", input }, await presser(installed.id));
            if (!("fix" in answer)) {
                throw unexpected(label, "fix");
            }
            return answer.fix;
        },
    };
    // Only a source declaring file types installs from a file; the daemon says which types install where.
    return files.length === 0 ? source : { ...source, installFile: (input) => install({ op: "installFile", input }) };
};

/** One source per enabled extension declaring an app source; the first installed wins an id, as for watch kinds. */
export const createExtensionSources = async (services: Services, raise: () => Promise<void> = desktopUp): Promise<AppSource[]> => {
    const sources = new Map<string, AppSource>();
    for (const extension of await installedExtensions(services)) {
        const source = extension.enabled ? extensionSource(services, extension, raise) : undefined;
        if (source !== undefined && !sources.has(source.id)) {
            sources.set(source.id, source);
        }
    }
    return [...sources.values()];
};
