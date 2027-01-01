import { procedure } from "../protocol/route-meta.js";
import {
    ArchiveAnswerSchema,
    ArchiveQuerySchema,
    AppFileInputSchema,
    AppFileSchema,
    AppFixInputSchema,
    AppFixStartedSchema,
    AppInstallFileSchema,
    AppInstallSchema,
    AppJobInputSchema,
    AppJobSchema,
    AppKeyInputSchema,
    AppLiftedSchema,
    AppLiftInputSchema,
    AppOpenedSchema,
    AppOpenSchema,
    AppsStateSchema,
    AppStoppedSchema,
    AppStopSchema,
} from "../schemas/native-apps.js";
import { OkSchema } from "../schemas/shared.js";

// Programs with a window, installed into this sandbox or onto one of the owner's computers (schemas/native-apps.ts):
// what each place has, what the catalog offers and how it would run in each place, and the presses that install, open
// and remove one. The Apps view draws a place's installed apps as its dock and the catalog as Get apps.
export const nativeAppsContract = {
    state: procedure
        .route({
            method: "GET",
            path: "/apps",
            summary: "Apps installed here and on your computers, and the catalog",
            description:
                "Every place an app can be installed (this sandbox and each of your computers), what is installed in each, the installs and removals under way, and the catalog: every app any source offers, with how it would run in each place and how well it was seen to. Sources that could not answer are named with why, and the rest are still listed.",
        })
        .output(AppsStateSchema),
    install: procedure
        .route({
            method: "POST",
            path: "/apps/install",
            summary: "Install an app from the catalog",
            description:
                "Starts installing one build of a catalog app in one place, through the source that offered it. Answers at once with the job; its progress, a question its installer asks, and its end arrive through GET /apps. An app installed in this sandbox is declared in its environment, so a rebuild brings it back.",
        })
        // It changes what this sandbox is made of, or acts on a computer: a person's press, never an extension's.
        .meta({ extension: false })
        .input(AppInstallSchema)
        .output(AppJobSchema),
    file: procedure
        .route({
            method: "GET",
            path: "/apps/file",
            summary: "What an installer is",
            description:
                "Reads an installer or package in the workspace, or in the Downloads of the PC this sandbox came with: the app's name, maker, version and picture as the file says them, where it was downloaded from, the catalog's listing of the same app when there is one, and what this sandbox would add before it could install it. Refused for a file that installs nothing.",
        })
        .input(AppFileInputSchema)
        .output(AppFileSchema),
    installFile: procedure
        .route({
            method: "POST",
            path: "/apps/install-file",
            summary: "Install an app from a file",
            description:
                "Installs an installer or package already in the workspace, or in the Downloads of the PC this sandbox came with (an .exe, .msi, .zip, .deb or AppImage), in one place: in this sandbox through the source that takes that kind of file, on one of your computers by handing it over and running it there. With `support`, what the sandbox lacks for it is added first. Answers with the job, which names the file. Refused, saying which kinds are taken, for any other file.",
        })
        // It changes what this sandbox is made of, or acts on a computer: a person's press, never an extension's.
        .meta({ extension: false })
        .input(AppInstallFileSchema)
        .output(AppJobSchema),
    open: procedure
        .route({
            method: "POST",
            path: "/apps/open",
            summary: "Open an installed app",
            description:
                "Starts an installed app: in a window of its own on the screen of the computer this sandbox runs on, when it may draw there; else on this sandbox's desktop (answered with its window, for a Browsers tab); or on the computer it is installed on. `where` picks one of the first two. With `command`, it is started with one of the commands GET /apps lists for it (a new private window, a new message).",
        })
        .input(AppOpenSchema)
        .output(AppOpenedSchema),
    stop: procedure
        .route({
            method: "POST",
            path: "/apps/stop",
            summary: "Quit a running app",
            description:
                "Asks an app to close, as its window's close button does, and answers whether it still runs: one with unsaved work asks first, in the window named. With `force` its programs are ended outright. The app is named by its key, or by a window it has on this sandbox's desktop.",
        })
        .input(AppStopSchema)
        .output(AppStoppedSchema),
    remove: procedure
        .route({
            method: "POST",
            path: "/apps/remove",
            summary: "Remove an installed app",
            description: "Starts removing an installed app from its place, and from this sandbox's environment when it was declared there.",
        })
        // It changes what this sandbox is made of, or acts on a computer: a person's press, never an extension's.
        .meta({ extension: false })
        .input(AppKeyInputSchema)
        .output(AppJobSchema),
    cancel: procedure
        .route({
            method: "POST",
            path: "/apps/jobs/cancel",
            summary: "Stop an install",
            description: "Stops an install or removal under way and cleans up what it had done.",
        })
        .meta({ extension: false })
        .input(AppJobInputSchema)
        .output(OkSchema),
    lift: procedure
        .route({
            method: "POST",
            path: "/apps/lift",
            summary: "Lift what blocks an app here",
            description:
                "Takes the one step a source says would let a blocked app run in a place: proposes its image layer for your approval and a rebuild (Windows support), or asks for a capability (a GPU, KVM, Docker). Answers with the need that waits on you.",
        })
        // It changes what this sandbox is made of, or acts on a computer: a person's press, never an extension's.
        .meta({ extension: false })
        .input(AppLiftInputSchema)
        .output(AppLiftedSchema),
    fix: procedure
        .route({
            method: "POST",
            path: "/apps/fix",
            summary: "Ask an agent to fix an install or an app",
            description: "Starts an agent on a failed install, or on an installed app whose last open failed, with what the source recorded about it.",
        })
        .input(AppFixInputSchema)
        .output(AppFixStartedSchema),
    archive: procedure
        .route({
            method: "GET",
            path: "/apps/archive",
            summary: "Search Debian's other apps",
            description:
                "Apps with a window in the Debian release this sandbox is built on, other than the ones the catalog already lists. Each says the app's version, that it comes from Debian, and that nobody tried it here. A short search, or one app by its id. Not part of GET /apps.",
        })
        .input(ArchiveQuerySchema)
        .output(ArchiveAnswerSchema),
};
