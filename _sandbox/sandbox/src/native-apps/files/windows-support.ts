import { errorMessage } from "@intentic/base/errors";
import type { AppFile } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppRefusal, type FileInstalling } from "../source.js";

/* WINDOWS SUPPORT, ADDED BY THE INSTALL THAT NEEDS IT (2026-12-31). A Windows installer runs here once two things are: the
   Windows apps extension, and Wine, which that extension's own steps put into the sandbox's image. Somebody who opened a
   Setup.exe was sent to the Extensions page for the one, to the Environment page for the other, and then back to the file.
   One press does all three now, having said what it adds: the extension from the official registry, its steps into the
   running container where the sandbox's computer can, and then the installer.

   Where only a rebuild puts them in (a hosted sandbox, a step that was changed), the restart is asked for at the next quiet
   moment, and the install goes on after it (file-installs.ts keeps it). */

export const WINDOWS_APPS = "intentic.windows-apps";
// What it takes before it is here to say so itself.
const WINDOWS_FILES: ReadonlySet<string> = new Set([".exe", ".msi"]);
// What its steps download and unpack to (its README's measured sizes).
const LAYER_BYTES = 2.5 * 1024 ** 3;

export type SupportNeeded = NonNullable<AppFile["support"]>;

/** Thrown once the support is on its way with a restart of this sandbox, which the install waits for. */
export class AfterRestart extends Error {
    constructor(
        // The restart starts by itself; else the owner starts it on the Environment page.
        readonly byItself: boolean,
    ) {
        super("Windows support goes in with a restart of this sandbox.");
        this.name = "AfterRestart";
    }
}

/** Each thing the support is made of, as this sandbox has it or gets it. */
export interface WindowsSupportSteps {
    readonly extension: () => Promise<"on" | "off" | "missing">;
    readonly addExtension: () => Promise<void>;
    // Whether Wine is in this container.
    readonly wine: () => Promise<boolean>;
    // Whether what is added to the image now goes in without a restart.
    readonly live: () => Promise<boolean>;
    // Puts the extension's steps into this container and resolves once that is through, however it ended; answers why it
    // failed where that was said.
    readonly putIn: (signal: AbortSignal) => Promise<string | undefined>;
    readonly restart: (askedBy: string | undefined) => Promise<boolean>;
    // Whether the extension answers, with Wine there for it.
    readonly answers: () => Promise<boolean>;
    readonly wait: (ms: number) => Promise<void>;
}

export interface WindowsSupport {
    /** What an install of this kind of file lacks here; undefined where nothing. */
    readonly needed: (type: string) => Promise<SupportNeeded | undefined>;
    /** Adds it, and resolves once a Windows installer runs here. Throws AfterRestart where that takes one. */
    readonly add: (told: Pick<FileInstalling, "say" | "signal"> & { readonly askedBy: string | undefined }) => Promise<void>;
    /** Whether it is all here: after a restart it was waiting for, once the extension answers. */
    readonly ready: () => Promise<boolean>;
}

const ANSWER_EVERY_MS = 1_000;
const ANSWERS_WITHIN = 90;

export const createWindowsSupport = (steps: WindowsSupportSteps): WindowsSupport => {
    // Its backend starts again as it is installed and as Wine arrives, which takes some seconds.
    const answered = async (): Promise<boolean> => {
        // allow(product-polling): a backend that starts tells nobody; bounded, and only while an install waits on it.
        for (let asked = 0; asked < ANSWERS_WITHIN; asked += 1) {
            if (await steps.answers()) {
                return true;
            }
            await steps.wait(ANSWER_EVERY_MS);
        }
        return false;
    };
    const ready = async (): Promise<boolean> => (await steps.wine()) && (await steps.extension()) === "on" && (await answered());
    return {
        needed: async (type) => {
            if (!WINDOWS_FILES.has(type)) {
                return undefined;
            }
            const [extension, wine] = [await steps.extension(), await steps.wine()];
            if (extension === "on" && wine) {
                return undefined;
            }
            return wine ? { what: "windows", restarts: false } : { what: "windows", bytes: LAYER_BYTES, restarts: !(await steps.live()) };
        },
        add: async ({ say, signal, askedBy }) => {
            say({ phase: "setup", detail: "Adding Windows support" });
            if ((await steps.extension()) !== "on") {
                await steps.addExtension().catch((error: unknown) => {
                    throw new AppRefusal("failed", `Windows support could not be added: ${errorMessage(error)}`);
                });
            }
            signal.throwIfAborted();
            if (!(await steps.wine())) {
                say({ phase: "setup", detail: "Downloading Windows support" });
                const failure = await steps.putIn(signal);
                signal.throwIfAborted();
                if (failure !== undefined) {
                    throw new AppRefusal("failed", `Windows support could not be added: ${failure}`);
                }
                if (!(await steps.wine())) {
                    throw new AfterRestart(await steps.restart(askedBy));
                }
            }
            say({ phase: "setup", detail: "Starting Windows support" });
            if (!(await answered())) {
                throw new AppRefusal("failed", "Windows support was added, but it does not answer yet. Try the install again in a moment.");
            }
        },
        ready,
    };
};
