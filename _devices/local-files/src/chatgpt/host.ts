import type { JsonValue } from "@intentic/base/json";
import { inPage } from "@intentic/browser/actions";
import { attachTo, megabytes } from "@intentic/browser/files";
import type { PageCall, PageStep } from "@intentic/ext-chatgpt/kit";
import {
    CHATGPT_PAGE,
    CHATGPT_SITE,
    type ChatgptHost,
    type ChatgptVoice,
    type ChatTiming,
    chatgptRead as read,
    chatgptSend as send,
    KitRefusal,
    type MemoryName,
    type Need,
    type ReadRequest,
    type SendRequest,
} from "@intentic/ext-chatgpt/kit/chatgpt";
import {
    about,
    collect,
    filesPage,
    looking,
    notAllowed,
    readOnly,
    Refused,
    type SandboxDesk,
    saveBytes,
    saveFrom,
    switchedOn,
} from "@intentic/host-agents";
import type { Collected } from "@intentic/sandbox-contract/webext";

// THE CHATGPT KIT'S HOST IN THE APP'S OWN BROWSER: the person's own signed-in ChatGPT in the desktop app's browser, for the kit's
// engine in @intentic/ext-chatgpt, which decides every step and every word the agent reads. The extension's host is
// _devices/webext (kits/chatgpt/chrome-host.ts); what this one does its own way is that a chat lives in a tab of the
// agent's, behind whatever the person has in front, and stays there for the next call. What each member means is said once,
// for every host, at the top of the kit's host.ts.

export const VOICE: ChatgptVoice = {
    page: (page) => `tab ${page}`,
    browser: `the Intentic app's browser`,
    snapshotTool: `snapshot`,
    saveTool: `save_media`,
    signedIn: `the person's own signed-in browser`,
    window: `a tab of yours`,
    sendAccess: `Needs chatgpt.com allowed in read and act; call ask_access if it says so. Files must be on your sandbox's artifacts shelf.`,
    asking: `That tab is in the Intentic app's browser, on their computer.`,
};

// The site the kit works on, by its origin, as the person allows it.
const SITE = new URL(CHATGPT_SITE.home).origin;

// Tabs a call is working in right now: a second prompt into the same chat mid-answer would be judged against the first
// one's baseline.
const busy = new Set<number>();

// What the kit keeps for each sandbox while this process runs: tab ids mean nothing after it, and the project is found again
// by its name.
const kept = new Map<string, Map<MemoryName, JsonValue>>();
const memoryOf = (sandbox: string): Map<MemoryName, JsonValue> => {
    const memory = kept.get(sandbox) ?? new Map<MemoryName, JsonValue>();
    kept.set(sandbox, memory);
    return memory;
};

const allowedFor = async (desk: SandboxDesk, need: Need): Promise<void> => {
    switchedOn(desk.scopes(), need === `act` ? [`read`, `act`] : [`read`]);
    const mode = (await looking(desk)).sites[SITE];
    if (mode !== `act` && mode !== need) {
        throw new Refused(mode === `read` ? readOnly(SITE) : notAllowed(SITE));
    }
};

// A step in ChatGPT's page as one script: each helper, then the step, in the world the page's own scripts never see, so
// `cleanup` is not run.
const stepScript = <Result>({ helpers, step }: PageStep<Result>): string => {
    // SAFETY: a PageCall's func and args were checked against each other where they were bound (pageCall).
    const calling = ({ func, args }: PageCall): string => inPage(func as (...args: readonly unknown[]) => unknown, ...args);
    return `(async () => { ${helpers.map((helper) => `await ${calling(helper)};`).join(` `)} return await ${calling(step)}; })()`;
};

// The files a prompt takes along and brings back.
const filesFor = (desk: SandboxDesk): Pick<ChatgptHost<Collected>, `collectFiles` | `allowFiles` | `attachFiles` | `saveImage` | `saveText`> => ({
    collectFiles: async (tickets) => {
        const files: Collected[] = [];
        for (const ticket of tickets) {
            files.push(await collect(desk, ticket));
        }
        return files;
    },
    // Asked when the prompt is (confirmSend, below), and as upload_file asks.
    allowFiles: async (_page, url, files) => {
        if (desk.scopes().confirm !== `always`) {
            return;
        }
        const what = files.map(({ name }) => name).join(`, `);
        const text = megabytes(files.reduce((total, { data }) => total + data.byteLength, 0));
        await desk.consent.ask(await looking(desk), {
            site: SITE,
            need: `act`,
            deed: { kind: `upload`, what, text },
            about: url,
            everyTime: true,
        });
    },
    attachFiles: async (page, files) => {
        for (const file of files) {
            try {
                await attachTo(filesPage(desk, page, SITE), CHATGPT_PAGE.fileInput, file);
            } catch (error) {
                const why = error instanceof Refused ? error.message : `ChatGPT's page did not answer while a file was attached.`;
                throw new Refused(`Nothing was sent: ${why} If it says the same again, tell the owner the ChatGPT kit needs fixing.`);
            }
        }
    },
    saveImage: async (page, src, stem) => await saveFrom(desk, { tab: page, site: SITE }, { address: src, name: stem, pointedAt: false }),
    saveText: async (text, stem) =>
        await saveBytes(desk, { data: new TextEncoder().encode(text), mimeType: `text/markdown`, name: stem, source: CHATGPT_SITE.host }),
});

const hostFor = (desk: SandboxDesk, prompt: string): ChatgptHost<Collected> => {
    const opened = new Set<number>();
    const close = async (page: number): Promise<void> => {
        // a tab the person closed meanwhile is closed
        await desk.browser.close(page).catch(() => undefined);
    };
    return {
        voice: VOICE,
        // Before anything opens: a site the person never allowed is never loaded.
        gate: async (need) => {
            try {
                await allowedFor(desk, need);
            } catch (error) {
                throw error instanceof Refused ? new Refused(`Nothing was opened. ${error.message}`) : error;
            }
        },
        permit: async (_page, need) => {
            try {
                await allowedFor(desk, need);
            } catch (error) {
                throw error instanceof Refused ? new KitRefusal(error.message) : error;
            }
        },
        // Beside the tab the agent works in, which stays the one its next call means.
        open: async (url) => {
            const { id } = await desk.browser.open(desk.folder, url);
            desk.mine.add(id);
            opened.add(id);
            busy.add(id);
            return { page: id, afterword: `` };
        },
        take: async (page) => {
            busy.add(page);
        },
        busy: (page) => busy.has(page),
        done: async (page, keep) => {
            busy.delete(page);
            if (opened.delete(page) && !keep) {
                await close(page);
            }
        },
        // One the person has taken over, or that moved on, stays.
        forget: async (page, showsChat) => {
            if (showsChat && desk.mine.has(page)) {
                await close(page);
            }
        },
        // The address of a page they have not let agents read is theirs: "" says there is one.
        address: async (page) => {
            const look = await desk.browser.look();
            const tab = look.tabs.find(({ id }) => id === page);
            return tab === undefined || desk.consent.readable(look, tab) ? tab?.url : ``;
        },
        navigate: async (page, url) => {
            await desk.browser.go(page, url);
        },
        run: async <Result>(page: number, step: PageStep<Result>): Promise<Result | undefined> => {
            // a page that was replaced mid-step answers nothing, which is what undefined says to the kit
            const answer = await desk.browser.run(page, SITE, stepScript(step)).catch(() => undefined);
            // SAFETY: a step answers its Result or null, as JSON.
            return answer === null || answer === undefined ? undefined : (answer as Result);
        },
        // An agent's tab says whose it is in the strip.
        announce: () => undefined,
        // Asked only when the card says every action is asked first: sending a prompt is not sensitive the way a payment is.
        confirmSend: async (_page, url) => {
            if (desk.scopes().confirm === `always`) {
                const deed = { kind: `type`, what: `ChatGPT`, text: prompt, submit: true } as const;
                await desk.consent.ask(await looking(desk), { site: SITE, need: `act`, deed, about: url, everyTime: true });
            }
        },
        ...filesFor(desk),
        sandboxName: async () => desk.name(),
        recall: async (name) => memoryOf(desk.sandbox).get(name),
        keep: async (name, value) => {
            memoryOf(desk.sandbox).set(name, value);
        },
    };
};

// What the two tools run: the kit's engine on this browser, its refusals turned into this browser's, so the agent reads the
// same words.
const refusing = async (work: () => Promise<string>): Promise<string> => {
    about({ site: SITE });
    try {
        return await work();
    } catch (error) {
        throw error instanceof KitRefusal ? new Refused(error.message) : error;
    }
};

/** chatgpt_send's files arrive as the tickets the sandbox added on the way, one per file. */
export const chatgptSend = async (
    desk: SandboxDesk,
    request: Omit<SendRequest, `files`> & { readonly tickets: readonly string[] },
    timing?: ChatTiming,
): Promise<string> => await refusing(async () => await send(hostFor(desk, request.prompt), { ...request, files: request.tickets }, timing));

export const chatgptRead = async (desk: SandboxDesk, request: ReadRequest, timing?: ChatTiming): Promise<string> =>
    await refusing(async () => await read(hostFor(desk, ``), request, timing));
