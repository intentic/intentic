import { errorMessage } from "@intentic/base/errors";
import {
    type AppFixInput,
    type AppFixStarted,
    type AppInstall,
    type AppInstallFile,
    type AppJobIn,
    type AppJobInput,
    type AppKeyInput,
    type AppLifted,
    type AppLiftInput,
    type AppOpen,
    type AppOpened,
    type AppPlaceInfo,
    type AppSourceAnswerIn,
    type AppStopKey,
    type AppStopped,
    type ExtensionAppsAnswer,
    type ExtensionAppsAnswerIn,
    ExtensionAppsAnswerSchema,
    type ExtensionAppsRequest,
} from "@intentic/sandbox-contract/schemas/native-apps";
import type { Disposable } from "./disposable.js";
import type { ExtensionCaller } from "./server.js";

// (2026-12-21) What an extension's backend answers for the app source its manifest declares (`contributes.appSources`),
// served with `api.apps.serve`: the daemon asks it beside its own Linux apps and the owner's computers, merges the
// answers into the Apps view (GET /apps), and hands it each press on what it offered (an install on one of its fits, an
// open or a removal of an app it listed as installed, a cancel of its job). Reached from the daemon alone, through a
// door of the backend host. A throw is the press refused, its message what the owner reads; within the daemon's deadline
// (eight seconds for `state`, a minute for the rest): a long install answers with its job at once and moves it on, and
// the daemon asks for the state again every second or two while any job it answered has not ended and the view is open.
export interface AppsHandlers {
    // What it offers and has for these places (the sandbox, then each of the owner's computers): its listings, its fits
    // on each place it can install to, the apps it installed and its jobs. It answers for its own places and builds and
    // leaves the rest out; the daemon drops anything naming a place it did not ask about.
    state(places: readonly AppPlaceInfo[], context: AppsCallContext): AppSourceAnswerIn | Promise<AppSourceAnswerIn>;
    install(input: AppInstall, context: AppsCallContext): AppJobIn | Promise<AppJobIn>;
    // Installs from a file in the workspace whose type the declaration's `files` names; absent: none of its types install.
    installFile?(input: AppInstallFile, context: AppsCallContext): AppJobIn | Promise<AppJobIn>;
    open(input: AppOpen, context: AppsCallContext): AppOpened | Promise<AppOpened>;
    // Quits a running app, asking it to close unless `force`; answers whether it still runs. Pressed only on an app its
    // state lists as `stoppable`; absent: it quits none.
    stop?(input: AppStopKey, context: AppsCallContext): AppStopped | Promise<AppStopped>;
    remove(input: AppKeyInput, context: AppsCallContext): AppJobIn | Promise<AppJobIn>;
    cancel(input: AppJobInput, context: AppsCallContext): void | Promise<void>;
    // Asks for what a blocked fit's `lift` names (a package for the image, a capability); absent: the daemon asks itself.
    lift?(input: AppLiftInput, context: AppsCallContext): AppLifted | Promise<AppLifted>;
    // Starts an agent on a failed job or a broken app; absent: the daemon starts one with the job's error.
    fix?(input: AppFixInput, context: AppsCallContext): AppFixStarted | Promise<AppFixStarted>;
}

export interface AppsCallContext {
    readonly signal: AbortSignal;
    // (2026-12-24, 2.95.0) Whoever pressed Fix: what `api.problems` and `api.daemon.asCaller` take, so the agent it starts is
    // theirs, held to their access. Absent on every other op, and from an older sandbox.
    readonly caller?: ExtensionCaller | undefined;
}

// (2026-12-21) One request of the Apps view handed to the app source a backend serves (`api.apps.serve`), and its
// answer, as the backend host's `POST /apps/<id>` door and the fake both hand it: an op the handlers leave out, and a
// throw, answer `{ error }` in the owner's words. What a handler hands back is parsed here rather than trusted to its
// type: an extension's code is JavaScript.
export const answerAppsRequest = async (handlers: AppsHandlers, request: ExtensionAppsRequest, signal: AbortSignal, caller?: ExtensionCaller): Promise<ExtensionAppsAnswer> => {
    const context: AppsCallContext = caller === undefined ? { signal } : { signal, caller };
    try {
        const answer = await answered(handlers, request, context);
        const parsed = ExtensionAppsAnswerSchema.safeParse(answer);
        return parsed.success ? parsed.data : { error: `Its answer to "${request.op}" was not one the Apps view reads.` };
    } catch (error) {
        const message = errorMessage(error);
        return { error: message.trim() === "" ? `"${request.op}" failed.` : message.slice(0, 500) };
    }
};

const answered = async (handlers: AppsHandlers, request: ExtensionAppsRequest, context: AppsCallContext): Promise<ExtensionAppsAnswerIn> => {
    switch (request.op) {
        case "state":
            return { state: await handlers.state(request.places, context) };
        case "install":
            return { job: await handlers.install(request.input, context) };
        case "installFile":
            return handlers.installFile === undefined ? { error: "It installs nothing from a file." } : { job: await handlers.installFile(request.input, context) };
        case "open":
            return { opened: await handlers.open(request.input, context) };
        case "stop":
            return handlers.stop === undefined ? { error: "It quits no app itself: close its window." } : { stopped: await handlers.stop(request.input, context) };
        case "remove":
            return { job: await handlers.remove(request.input, context) };
        case "cancel":
            await handlers.cancel(request.input, context);
            return { ok: true };
        case "lift":
            return handlers.lift === undefined ? { lifted: {} } : { lifted: await handlers.lift(request.input, context) };
        case "fix":
            return handlers.fix === undefined ? { error: "It starts no agent on its own." } : { fix: await handlers.fix(request.input, context) };
    }
};

// The app source a backend serves: only when the manifest declares one (`contributes.appSources`), and handlers disposed
// let go only while they are still the ones served.
export const createAppsHandlers = (id: string, declared: boolean) => {
    let served: AppsHandlers | undefined;
    return {
        serve: (handlers: AppsHandlers): Disposable => {
            if (!declared) {
                throw new Error(`extension "${id}" served apps without declaring an app source: declare contributes.appSources in its manifest`);
            }
            served = handlers;
            return {
                dispose: () => {
                    if (served === handlers) {
                        served = undefined;
                    }
                },
            };
        },
        handlers: (): AppsHandlers | undefined => served,
    };
};
