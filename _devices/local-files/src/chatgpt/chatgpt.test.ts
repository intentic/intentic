import { runInThisContext } from "node:vm";
import type { ChatTiming } from "@intentic/ext-chatgpt/kit/chatgpt";
import {
    CHAT_ID,
    type FakeAccount,
    type FakeChatgpt,
    type FakeOptions,
    fakePageAt,
    giveEveryElementABox,
    mountFakeChatgpt,
} from "@intentic/ext-chatgpt/kit/chatgpt/testing";
import { Refused, type SandboxDesk } from "@intentic/host-agents";
import { WebExtScopesSchema } from "@intentic/sandbox-contract/webext";
import { dom } from "@intentic/testing/dom";
import { chatgptRead, chatgptSend } from "./host.js";
import { CHATGPT_TOOLS } from "./tools.js";

// chatgpt_send and chatgpt_read on Intentic Browser: the kit's engine over this host, its steps run as the very text the app
// runs, in the kit's stand-in ChatGPT page. The app and the sandbox's file doors are here; whether a tool is let through at
// all is sandbox-tools.ts's, and the whole of it over the real protocol _sandbox/sandbox's.

type Tab = Awaited<ReturnType<SandboxDesk[`browser`][`open`]>>;

const SITE = `https://chatgpt.com`;
const SANDBOX = `https://sandbox-1.example.dev`;
const FAST: ChatTiming = { capMs: 4000, roundMs: 400, settleMs: 30, readyMs: 300, stepMs: 300, silentMs: 1000, retryMs: 5, uploadMs: 300 };

let page: FakeOptions = {};
let fake: FakeChatgpt | undefined;
let account: FakeAccount = { projects: [] };
let app: {
    paused: boolean;
    mode: `read` | `act` | undefined;
    tabs: Tab[];
    asked: Parameters<SandboxDesk[`consent`][`ask`]>[1][];
    says: (question: Parameters<SandboxDesk[`consent`][`ask`]>[1]) => boolean;
    confirm: `sensitive` | `always`;
};
let saved: { readonly name: string; readonly type: string }[] = [];

const load = (tab: { id: number; url: string }): void => {
    const move = (path: string): void => {
        app.tabs = app.tabs.map((held) => (held.id === tab.id ? { ...held, url: `${SITE}${path}` } : held));
    };
    const kind = fakePageAt(tab.url, account);
    if (kind !== undefined) {
        fake = mountFakeChatgpt({
            ...page,
            ...kind,
            account,
            onRoute: move,
            onNavigate: (path) => {
                move(path);
                load({ id: tab.id, url: `${SITE}${path}` });
            },
        });
    }
};

const at = (id: number, url: string): Tab => {
    const tab: Tab = { id, url, site: new URL(url).origin, title: `ChatGPT`, loading: false, agent: true };
    app.tabs = [...app.tabs.filter((held) => held.id !== id), tab];
    load(tab);
    return tab;
};

const never = (): Promise<never> => Promise.reject(new Error(`not this test's`));
const newDesk = (sandbox = SANDBOX): SandboxDesk => ({
    browser: {
        look: async () => ({ paused: app.paused, sites: app.mode === undefined ? {} : { [SITE]: app.mode }, tabs: app.tabs }),
        open: async (_folder, url) => at(100 + app.tabs.length, url),
        go: async (id, url) => at(id, url),
        // As the app runs one: the text alone, in the page, refused where the tab is gone.
        run: async (id, _site, script) => (app.tabs.some((held) => held.id === id) ? await runInThisContext(script) : never()),
        close: async (id) => {
            app.tabs = app.tabs.filter((held) => held.id !== id);
        },
        settle: never,
        picture: never,
        allow: never,
        did: never,
    },
    consent: {
        covers: () => true,
        readable: (_look, tab) => tab.site === SITE,
        showed: () => undefined,
        read: never,
        ask: async (_look, question) => {
            app.asked.push(question);
            if (!app.says(question)) {
                throw new Refused(`The person said no.`);
            }
        },
    },
    // SAFETY: none of these verbs is ChatGPT's to use; one that was would say it is not a function.
    app: {} as SandboxDesk[`app`],
    folder: undefined,
    sandboxes: () => [],
    mine: new Set(),
    tab: 7,
    sandbox,
    token: `iwx_test`,
    scopes: () => WebExtScopesSchema.parse({ confirm: app.confirm }),
    called: `Intentic Browser 1.0 on Linux`,
    name: () => `studio`,
    tries: new Map(),
});

// The sandbox's two file doors.
const doors = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    if (String(url).endsWith(`/file`)) {
        return new Response(`the brief`, { headers: { "content-type": `application/pdf`, "x-intentic-name": `brief.pdf` } });
    }
    saved.push({ name: decodeURIComponent(headers.get(`x-intentic-name`) ?? ``), type: headers.get(`content-type`) ?? `` });
    return Response.json({ ok: true, path: `/work/kept`, bytes: 3, mimeType: headers.get(`content-type`) });
};

// jsdom has no DataTransfer, by which a file is handed to an input.
class FakeTransfer {
    readonly files: File[] = [];
    readonly items = { add: (file: File) => this.files.push(file) };
}
const { fetch: before } = globalThis;

beforeAll(() => {
    dom.reconfigure({ url: `${SITE}/` });
    Object.assign(globalThis, { DataTransfer: FakeTransfer, fetch: doors });
});
afterAll(() => {
    Object.assign(globalThis, { fetch: before });
});
beforeEach(() => {
    giveEveryElementABox();
    window.intenticChatgpt = undefined;
    document.body.innerHTML = ``;
    [page, fake, account, saved] = [{}, undefined, { projects: [] }, []];
    app = {
        paused: false,
        mode: `act`,
        asked: [],
        says: () => true,
        confirm: `sensitive`,
        tabs: [{ id: 7, url: `https://docs.example/`, site: `https://docs.example`, loading: false, agent: true }],
    };
});

const ask = (desk: SandboxDesk, prompt: string, more: Partial<Parameters<typeof chatgptSend>[1]> = {}) =>
    chatgptSend(desk, { prompt, mode: `chat`, tickets: [], personalized: false, temporary: false, ...more }, FAST);

test(`a prompt goes to a chat in the sandbox's own project, in a tab of its own that stays for the next`, async () => {
    page = { replies: [{ kind: `text`, text: `Option B.` }] };
    const desk = newDesk();
    const answer = await ask(desk, `Compare A and B.`);
    expect(fake?.sent).toEqual([`Compare A and B.`]);
    expect(account.projects.map(({ name, memory }) => [name, memory])).toEqual([[`Intentic · studio`, `project`]]);
    expect(answer).toContain(`ChatGPT answered.\nChat: "${CHAT_ID}" (in this sandbox's ChatGPT project), in tab 101,`);
    expect(answer).toContain(`ChatGPT wrote:\nOption B.`);
    // Where the agent works now is as it was, and nobody was asked.
    expect([desk.tab, [...desk.mine], app.asked.length]).toEqual([7, [101], 0]);
    expect(await chatgptRead(desk, { chat: CHAT_ID }, FAST)).toContain(`in tab 101`);
});

test(`nothing opens where the site is not allowed, is read only, or agents are paused`, async () => {
    const refusals: string[] = [];
    const tried = async (): Promise<void> => {
        refusals.push(
            await ask(newDesk(`https://two.example.dev`), `Hello`).catch((error: Error) =>
                error instanceof Refused ? error.message : `not refused`,
            ),
        );
    };
    app.mode = undefined;
    await tried();
    app.mode = `read`;
    await tried();
    [app.mode, app.paused] = [`act`, true];
    await tried();
    expect(refusals).toEqual([
        expect.stringContaining(`Nothing was opened. Not allowed on chatgpt.com. Call ask_access`),
        expect.stringContaining(`Nothing was opened. chatgpt.com is allowed for reading only`),
        expect.stringContaining(`Nothing was opened. The person paused agents`),
    ]);
    expect(app.tabs.length).toBe(1);
});

test(`a file goes with the prompt, and nobody is asked about it by default`, async () => {
    page = { replies: [{ kind: `text`, text: `Read it.` }] };
    await ask(newDesk(`https://three.example.dev`), `Read this.`, { tickets: [`t1`] });
    expect([fake?.sent, fake?.attached, app.asked]).toEqual([[`Read this.`], [`brief.pdf`], []]);
});

test(`where the card has everything asked about, the prompt and its file are, and nothing is sent on a no to the file`, async () => {
    page = { replies: [{ kind: `text`, text: `Hi.` }] };
    app.confirm = `always`;
    app.says = ({ deed }) => deed.kind !== `upload`;
    await expect(ask(newDesk(`https://four.example.dev`), `Say hi.`, { tickets: [`t1`] })).rejects.toThrow(`The person said no.`);
    expect(app.asked).toMatchObject([
        { deed: { kind: `type`, what: `ChatGPT`, text: `Say hi.`, submit: true } },
        { site: SITE, deed: { kind: `upload`, what: `brief.pdf`, text: `9 bytes` } },
    ]);
    expect([fake?.sent, fake?.attached]).toEqual([[], []]);
});

test(`a long answer is saved in the sandbox as a file`, async () => {
    page = { replies: [{ kind: `text`, text: `A long word. `.repeat(3000) }] };
    expect(await ask(newDesk(`https://five.example.dev`), `Go on.`, { name: `essay` })).toContain(`/work/kept`);
    expect(saved).toEqual([{ name: `essay`, type: `text/markdown` }]);
});

test(`a file with no ticket of the sandbox's sends nothing`, async () => {
    const send = CHATGPT_TOOLS.find(({ tool }) => tool.name === `chatgpt_send`);
    expect(send?.needs).toEqual([`read`, `act`]);
    await expect(send?.tool.call({ prompt: `Read this.`, files: [`/work/a.pdf`] }, newDesk())).rejects.toThrow(
        `takes a file only through its sandbox`,
    );
    expect(fake).toBeUndefined();
});
