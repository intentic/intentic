import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseJsonWith } from "@intentic/base/json";
import { historyInput, Keeper, type KeptScreen, readHistory } from "@intentic/desktop-automation/history";
import type { Log } from "@intentic/local-agent";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsPastKeepArgs,
    INTENTIC_OS_DEFAULT_SETTINGS_PATH,
    INTENTIC_OS_OWNER_SETTINGS_PATH,
    INTENTIC_OS_RELEASE_PATH,
    IntenticOsScreenHistorySchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import type { McpTool } from "@intentic/sandbox-contract/peer-mcp-server";
import { deviceTool } from "../../device-tool.js";
import { assertScope, ScopeError } from "../../policy.js";
import { assertDesktop } from "../../session.js";
import { icPath } from "../ic-binary.js";
import { onFileChange } from "../programs/file-changes.js";

/* THE LAST FIVE MINUTES OF THE SCREEN, on a machine with Intentic OS whose owner turned that on. `ic os past keep` holds them
   in its own memory and leaves out what nobody may see again; this agent starts it while the setting is on, and lets a
   sandbox that may see the screen read them. Turned off, it ends, and what it held is gone. */

// A keeper that ended (sway was started again), or a session that is not there yet, tells nobody; neither does a folder that
// could not be watched.
const LOOK_AGAIN_MS = 30_000;

interface Program extends KeptScreen {
    readonly unavailable: () => Promise<string | undefined>;
    readonly close: () => void;
}

export interface PastDeps {
    /** The owner's settings last, which win over the image's. */
    readonly settings: readonly string[];
    readonly open: () => Program;
    readonly everyMs?: number;
}

const DEPS: PastDeps = {
    settings: [INTENTIC_OS_DEFAULT_SETTINGS_PATH, INTENTIC_OS_OWNER_SETTINGS_PATH],
    open: () => new Keeper([icPath(), ...icOsPastKeepArgs()]),
};

export class ScreenPast {
    readonly #deps: PastDeps;
    #program: Program | undefined;
    #log: Log | undefined;
    // What the log was told last: why it is not kept, or "" once it is.
    #said: string | undefined;
    #timer: NodeJS.Timeout | undefined;
    #unwatch: (() => void) | undefined;

    constructor(deps: PastDeps = DEPS) {
        this.#deps = deps;
    }

    async #isOn(): Promise<boolean> {
        let on = false;
        for (const file of this.#deps.settings) {
            // a machine without the file says nothing by it
            const text = await readFile(file, "utf8").catch(() => "");
            on = parseJsonWith(text, IntenticOsScreenHistorySchema)?.screenHistory ?? on;
        }
        return on;
    }

    /** Keeps the screen from now on while the owner has that on, until `stop`. */
    start(log: Log): { readonly stop: () => void } {
        this.#log = log;
        const owners = this.#deps.settings.at(-1);
        this.#unwatch = owners === undefined ? undefined : onFileChange(owners, () => void this.#look());
        void this.#look();
        // allow(product-polling): a keeper that ended and a session that is not there yet push nothing (LOOK_AGAIN_MS)
        this.#timer = setInterval(() => void this.#look(), this.#deps.everyMs ?? LOOK_AGAIN_MS);
        // Never what keeps the agent running.
        this.#timer.unref();
        return {
            stop: () => {
                this.#unwatch?.();
                clearInterval(this.#timer);
                this.#end();
            },
        };
    }

    #end(): void {
        this.#program?.close();
        this.#program = undefined;
        this.#said = undefined;
    }

    async #look(): Promise<string | undefined> {
        if (!(await this.#isOn())) {
            this.#end();
            return OFF;
        }
        try {
            assertDesktop();
        } catch (error) {
            return error instanceof Error ? error.message : undefined;
        }
        const why = await (this.#program ??= this.#deps.open()).unavailable();
        if ((why ?? "") !== this.#said) {
            this.#log?.(why === undefined ? "keeping the last five minutes of the screen" : `the last five minutes of the screen are not kept: ${why}`);
            this.#said = why ?? "";
        }
        return why;
    }

    /** What is kept now, for a sandbox that may see the screen. */
    async read(scopes: DeviceScopes): Promise<KeptScreen> {
        assertScope(scopes, "screen");
        const why = await this.#look();
        if (why !== undefined || this.#program === undefined) {
            throw why === OFF ? new ScopeError(OFF) : new Error(`The last minutes of the screen cannot be read: ${why ?? OFF}`);
        }
        return this.#program;
    }
}

const OFF =
    "Nothing is kept of this device's screen, so what was on it before now cannot be seen. Its owner can turn that on in System settings, Lock and privacy, and only they can: from then on the last five minutes can be read here.";

const screenPast = new ScreenPast();

/** Keeps the last five minutes of the screen for as long as the agent runs, where there is Intentic OS. */
export const startScreenPast = (log: Log): { readonly stop: () => void } | undefined => (existsSync(INTENTIC_OS_RELEASE_PATH) ? screenPast.start(log) : undefined);

const PAST_TOOLS = (past: ScreenPast): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_screen_history",
        description:
            'What was on this device\'s screens in the last five minutes, for something that is not there any more: "an error flashed up a minute ago". Without `moment` it lists the moments the screen changed, with when, where, which window was in front and whether it went away again, and one picture of those most worth a look; then pass the `moment` you want to see its whole screen, and `region` to read small text in it. Take `from` and `to` from what the person says, with room around it. The list says when nothing was kept and why: the lock screen, private windows, web browsers other than Intentic\'s and passwords never are. Nothing is kept unless the owner turned it on. Requires the \'See the screen\' permission.',
        input: historyInput,
        run: async (ask, scopes) => await readHistory(await past.read(scopes), ask),
    }),
];

/** The tool, on a machine that is Intentic OS and nowhere else, like osTools. */
export const pastTools = (release: string = INTENTIC_OS_RELEASE_PATH, past: ScreenPast = screenPast): McpTool<DeviceScopes>[] =>
    existsSync(release) ? PAST_TOOLS(past) : [];
