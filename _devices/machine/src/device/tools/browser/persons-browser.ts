import { existsSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "@intentic/base/escape";
import { type AskedDeed, type Browser, BrowserError, type IntenticBrowser, intenticBrowser } from "@intentic/browser";
import { detailOf } from "@intentic/browser/calls";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { INTENTIC_BROWSER_SOCKET, INTENTIC_OS_RELEASE_PATH } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { McpTool } from "@intentic/sandbox-contract/peer-mcp-server";

// THE PERSON'S OWN BROWSER, where a device has one these tools reach: Intentic Browser on Intentic OS (2026-12-31). Its tabs
// are signed in as the person, so beside the device card's switches, which let an agent click and type on this very screen,
// the browser's own word holds: agents paused there do nothing, a site they are only to read is not acted on, and money, a
// password or a deletion is asked of the person each time, in the browser. A page of this computer (an app somebody is
// building) is asked about by nobody.

export const personsBrowser = (release: string = INTENTIC_OS_RELEASE_PATH, env: NodeJS.ProcessEnv = process.env): IntenticBrowser | undefined =>
    existsSync(release) ? intenticBrowser(join(env["XDG_RUNTIME_DIR"] ?? `/run/user/${process.getuid?.() ?? 0}`, INTENTIC_BROWSER_SOCKET)) : undefined;

type Door = Pick<IntenticBrowser, "allowed" | "ask" | "front">;

const hostOf = (sandbox: string): string => (URL.canParse(sandbox) ? new URL(sandbox).host : sandbox);

const ofThisComputer = (url: string): boolean => URL.canParse(url) && /^(?:localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(new URL(url).hostname);

const said = (deed: AskedDeed): string => (deed.kind === "click" ? `click "${deed.what}"` : `type into "${deed.what}" and submit it`);

/** `web` with the person's word held to before anything is done on a page. `caller` names the sandbox whose agent acts. */
export const inPersonsBrowser = (web: Browser, door: Door, caller: () => string): Browser => {
    const standing = async (): Promise<Awaited<ReturnType<Door["allowed"]>>> => {
        const at = await web.current();
        if (at?.chosen === false) {
            // Whatever is in front of the person is read as "the page", and never acted on unseen.
            throw new BrowserError("No tab is chosen yet: browser_tabs lists those open in Intentic Browser and switches to one, browser_open opens a page in a tab of your own.");
        }
        const allowed = at === undefined ? undefined : await door.allowed(at.id);
        if (allowed?.mode === "read") {
            throw new BrowserError(`The person at this computer lets agents read ${allowed.tab.site} in their browser, and do nothing there.`);
        }
        // They see what is done there; read, a page stays where they have it.
        if (allowed?.tab.front === false) {
            await door.front(allowed.tab.id);
        }
        return allowed;
    };
    const acting =
        <Args extends unknown[], Done>(act: (...args: Args) => Promise<Done>) =>
        async (...args: Args): Promise<Done> => {
            await standing();
            return await act(...args);
        };
    // What it is done to is looked at again once the person has answered: the yes was for what stood there.
    const agreed = async (target: string, deedOf: (what: string) => AskedDeed): Promise<void> => {
        const allowed = await standing();
        const about = await web.describe(target);
        if (allowed === undefined || !about.sensitive || ofThisComputer(allowed.tab.url)) {
            return;
        }
        const deed = deedOf(about.name);
        const sandbox = caller();
        const answer = await door.ask(allowed.tab.id, { url: sandbox, name: hostOf(sandbox) }, deed);
        if (answer === "waiting") {
            throw new BrowserError(`The person at this computer has not answered yet: Intentic Browser asks them whether you may ${said(deed)} on ${allowed.tab.site}. The same call asks again.`);
        }
        if (answer === "no") {
            throw new BrowserError(`The person at this computer said no: you may not ${said(deed)} on ${allowed.tab.site}.`);
        }
        if ((await web.describe(target)).name !== about.name) {
            throw new BrowserError("The page changed while the person was asked, so nothing was done. Take a new snapshot.");
        }
    };
    return {
        ...web,
        click: async (target) => {
            await agreed(target, (what) => ({ kind: "click", what }));
            await web.click(target);
        },
        fill: async (target, text, submit) => {
            if (submit === true) {
                await agreed(target, (what) => ({ kind: "type", what, text, submit }));
            } else {
                await standing();
            }
            return await web.fill(target, text, submit);
        },
        press: acting(web.press),
        hover: acting(web.hover),
        selectOption: acting(web.selectOption),
        setFiles: acting(web.setFiles),
        handleDialog: acting(web.handleDialog),
        evaluate: acting(web.evaluate),
    };
};

// A tool as the browser's own list names it (@intentic/browser's calls.ts); one it has no word for goes by its name here.
const LISTED: Readonly<Record<string, string>> = {
    browser_navigate: "open",
    browser_type: "fill",
    browser_fill: "fill",
    browser_press_key: "key",
    browser_file_upload: "upload_file",
};

const fieldsOf = (args: unknown): Readonly<Record<string, unknown>> => (isRecord(args) ? args : {});

const whatOf = (tool: string, args: Readonly<Record<string, unknown>>): string => {
    const element = args["element"] ?? args["target"];
    if (tool === "click" || tool === "fill" || tool === "hover") {
        return typeof element === "string" ? element : "";
    }
    return detailOf(tool, tool === "upload_file" && Array.isArray(args["paths"]) ? { path: args["paths"][0] } : args);
};

/** The same tools, each call told to the browser as it ends, for the list of what agents did that the person reads there. */
export const listedInBrowser = (tools: readonly McpTool<DeviceScopes>[], web: () => Browser, door: Pick<IntenticBrowser, "allowed" | "did">, caller: () => string): McpTool<DeviceScopes>[] =>
    tools.map((tool) => ({
        ...tool,
        call: async (args, scopes) => {
            const by = hostOf(caller());
            const tell = async (ok: boolean): Promise<void> => {
                const name = LISTED[tool.name] ?? tool.name.replace(/^browser_/, "");
                const what = whatOf(name, fieldsOf(args));
                const at = await web().current();
                const site = at === undefined ? undefined : (await door.allowed(at.id))?.tab.site;
                await door.did({ by, tool: name, ...(what === "" ? {} : { what }), ...(site == null ? {} : { site }), ok });
            };
            let ok = false;
            try {
                const answer = await tool.call(args, scopes);
                ok = answer["isError"] !== true;
                return answer;
            } finally {
                // a browser that is not there keeps no list, and the call has said so itself
                void tell(ok).catch(() => undefined);
            }
        },
    }));
