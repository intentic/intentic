import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { useBackDismiss } from "@intentic/ui";
import { activeLocale, setLocale } from "@intentic/ui/i18n";
import { useTextSize } from "@intentic/ui/text-size";
import { useTheme } from "@intentic/ui/theme";
import { homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { DaemonSession } from "@intentic/sandbox-contract/schemas/system";
import { effectScope, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import type { IntenticNative, NativeMessage } from "../app/environments/nativeApp";
import { useSkin } from "../skins/useSkin";

// The router inside the Android app's WebView, against a real router in the shell's shape. The page is the app's from
// the first read of the flag on, so the tab says so before the module is loaded; every case stands up its own router.
sessionStorage.setItem(`intentic.embed`, `native`);
const { nativePageBar, useOwnBar } = await import(`../app/environments/nativeBar`);
const { onNativeHangUp } = await import(`../app/environments/nativeCall`);
const { installNativeApp, nativeRoutedPath, nativeScreen, withoutEmbedQuery } = await import(`./nativeHandoff`);

const view = { render: () => null };

// The sandbox every address below is in, and its pages inside it: the shell's own addresses.
const SB = `sbx_1`;
const inside = (link: Parameters<typeof insidePath>[1]): string => insidePath(SB, link);

/** The app's object, recording what the page told it, as the methods addJavascriptInterface injects. */
const appHearing = () => {
    const told: NativeMessage[] = [];
    const native: IntenticNative = {
        open: (path) => void told.push({ kind: `open`, path }),
        signOut: () => void told.push({ kind: `signOut` }),
        routed: (path, title, canGoBack) => void told.push({ kind: `routed`, path, title, canGoBack }),
        back: () => void told.push({ kind: `back` }),
        head: (title, own) => void told.push({ kind: `head`, title, own }),
    };
    window.intenticNative = native;
    return { opened: () => told.flatMap((message) => (message.kind === `open` ? [message.path] : [])), told };
};

/** The tab's history as the page reads it: where it stands, and the step back a sheet or a page listens for. */
const tabHistory = (start: number) => {
    let at = start;
    return { position: (): number => at, stepBack: (): void => void (at -= 1), forward: (): void => void (at += 1), at: (): number => at };
};

// The shell's shape: its pages inside a sandbox, and the old addresses an installed app still hands over.
const stage = (start = 3) => {
    const history = tabHistory(start);
    const adopted: [string, DaemonSession][] = [];
    const router: Router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/login`, component: view },
            {
                path: `/`,
                component: view,
                children: [
                    { path: ``, redirect: inside(page.agents()) },
                    { path: `s/:sandbox/agents`, component: view },
                    { path: `s/:sandbox/agents/:id`, component: view },
                    { path: `s/:sandbox/agents/:id/pages/:page`, component: view },
                    { path: `s/:sandbox/chat`, component: view },
                    { path: `s/:sandbox/menu`, component: view },
                    { path: `s/:sandbox/settings/:tab?`, component: view, meta: { title: () => `Sandbox` } },
                    { path: `s/:sandbox/account/:tab?`, component: view, meta: { title: () => `Settings` } },
                    { path: `agents/:id/pages/:page`, component: view },
                    { path: `sandbox/:tab?`, component: view, meta: { title: () => `Sandbox` } },
                ],
            },
        ],
    });
    installNativeApp(router, {
        show: async (path) => {
            await router.push(path);
            history.forward();
        },
        activeConversation: async () => `cnv_open`,
        draftedHere: async (id) => id === `cnv_drafted`,
        adoptSession: (sandboxId, session) => void adopted.push([sandboxId, session]),
        position: history.position,
        stepBack: history.stepBack,
    });
    const embed = window.intenticEmbed;
    if (embed === undefined) {
        throw new Error(`installNativeApp set no window.intenticEmbed`);
    }
    return { router, history, adopted, embed };
};

beforeEach(() => {
    useSkin().setLook(`system`);
    localStorage.clear();
    sessionStorage.removeItem(`intentic.embed.look`);
    sessionStorage.removeItem(`intentic.embed.back`);
    delete window.intenticNative;
    delete window.intenticEmbed;
    useSkin().handLook(undefined);
});

const at = (fullPath: string) => {
    const url = new URL(fullPath, `https://app.intentic.dev`);
    return { path: url.pathname, query: Object.fromEntries(url.searchParams), fullPath };
};

// What the app is handed for an address: the path it opens, `chat` for the chat's own conversation, or nothing.
const handed = (fullPath: string): string | undefined => {
    const screen = nativeScreen(at(fullPath));
    return screen?.kind === `open` ? screen.path : screen?.kind;
};

// Every installed app parses `/agents/<id>` and reads `?sandbox=`, so that is the form it is handed whatever form the
// address came in; an address from before frames names no sandbox unless its query does.
it.each<[string, string | undefined]>([
    [inside(page.agents()), `/agents?sandbox=sbx_1`],
    [homePath(SB, page.agents()), `/agents?sandbox=sbx_1`],
    [inside(page.agents({ query: { view: `changes` } })), `/agents?view=changes&sandbox=sbx_1`],
    [inside(page.agent(`cnv_1`, { query: { view: `chat` } })), `/agents/cnv_1?view=chat&sandbox=sbx_1`],
    [inside(page.menu()), `/menu?sandbox=sbx_1`],
    [`/login?returnTo=%2Fs%2Fsbx_1%2Faccount`, `/login?returnTo=%2Fs%2Fsbx_1%2Faccount`],
    [`/agents?sandbox=sbx_2`, `/agents?sandbox=sbx_2`],
    [`/agents/cnv_1`, `/agents/cnv_1`],
    // A conversation is its own screen however the route named it.
    [`/settings?conversation=a/b`, `/agents/a%2Fb`],
    [inside(page.account(undefined, { query: { conversation: `a/b` } })), `/agents/a%2Fb?sandbox=sbx_1`],
    [inside(page.agents({ query: { focus: `cnv_2` } })), `/agents/cnv_2?sandbox=sbx_1`],
    [inside(page.chat({ query: { focus: `cnv_3` } })), `/agents/cnv_3?sandbox=sbx_1`],
    // An agent's Changes and its full-screen pages, which the app shows in this page.
    [inside(page.agent(`cnv_1`, { query: { view: `changes` } })), undefined],
    [inside(page.agentPage(`cnv_1`, `a1b2c3d4e5`)), undefined],
    [`/agents/cnv_1?view=changes`, undefined],
    [inside(page.agent(`cnv_1`, { query: { view: `whole` } })), undefined],
    [`/agents/cnv_1/pages/a1b2c3d4e5`, undefined],
    // One need alone, which the app opens here for a kind its own screens cannot draw.
    [inside(page.need(`n1`)), undefined],
    [inside(page.account()), undefined],
    [homePath(SB), undefined],
    [`/sandbox/models`, undefined],
    [`/agentsmith`, undefined],
    [`/loginx`, undefined],
])(`%s is the app's screen %s`, (path, expected) => {
    expect(handed(path)).toBe(expected);
});

it.each([
    [inside(page.chat()), SB],
    [`/chat`, undefined],
])(`%s is the chat, whose open conversation only the guard reads`, (path, sandbox) => {
    expect(nativeScreen(at(path))).toEqual({ kind: `chat`, sandbox });
});

// The app keeps where the page last was and shows it again later, reading its `?sandbox=` to hand that sandbox's session
// over first.
it.each([
    [inside(page.account(`appearance`, { hash: `voice` })), `/settings/appearance?sandbox=sbx_1#voice`],
    [homePath(SB, page.workspace(`src/a.ts`)), `/workspace/src/a.ts?sandbox=sbx_1`],
    [homePath(SB), homePath(SB)],
    [`/setup?sandbox=x`, `/setup?sandbox=x`],
])(`tells the app the page at %s is at %s`, (path, told) => {
    expect(nativeRoutedPath(at(path))).toBe(told);
});

describe(`the app's address keys`, () => {
    it(`come off the route, every other key and the hash kept`, () => {
        expect(
            withoutEmbedQuery({
                path: `/settings`,
                query: { embed: `native`, look: `dark`, phone: `pair`, newagent: `sheet`, back: `app`, bar: `1`, calls: `app`, shell: `app`, tab: `x` },
                hash: `#voice`,
            }),
        ).toEqual({
            path: `/settings`,
            query: { tab: `x` },
            hash: `#voice`,
            replace: true,
        });
        expect(withoutEmbedQuery({ path: `/settings`, query: { tab: `x` }, hash: `` })).toBeUndefined();
        // A sign-in link's own `?phone=`, which the app did not write.
        expect(withoutEmbedQuery({ path: `/login/confirm`, query: { phone: `1` }, hash: `` })).toBeUndefined();
    });

    it(`are gone from the address the first navigation lands on`, async () => {
        const { router } = stage();
        appHearing();
        await router.push(`${inside(page.account(`account`))}?embed=native&look=dark&found=claude`);
        expect(router.currentRoute.value.fullPath).toBe(inside(page.account(`account`, { query: { found: `claude` } })));
    });
});

describe(`a navigation to one of the app's screens`, () => {
    it(`is handed to the app, in the form it reads, and goes nowhere here`, async () => {
        const { router } = stage();
        const app = appHearing();
        await router.push(inside(page.account()));

        await router.push(inside(page.agent(`cnv_1`)));
        await router.push(inside(page.menu()));
        await router.push(`/login?returnTo=/s/sbx_1/account`);

        expect(app.opened()).toEqual([`/agents/cnv_1?sandbox=sbx_1`, `/menu?sandbox=sbx_1`, `/login?returnTo=/s/sbx_1/account`]);
        expect(router.currentRoute.value.fullPath).toBe(inside(page.account()));
    });

    // The home redirect's own target, the board, is what the app is told: the guard reads where a navigation lands.
    it(`is caught after a redirect, as the place it was redirected to`, async () => {
        const { router } = stage();
        const app = appHearing();
        await router.push(inside(page.sandboxSettings()));
        await router.push(`/`);
        expect(app.opened()).toEqual([`/agents?sandbox=sbx_1`]);
    });

    it(`to the chat opens the conversation the chat has open, in the chat's sandbox`, async () => {
        const { router } = stage();
        const app = appHearing();
        await router.push(inside(page.account()));
        await router.push(inside(page.chat()));
        expect(app.opened()).toEqual([`/agents/cnv_open?sandbox=sbx_1`]);
    });

    it(`stays in the page for a chat not sent yet that carries more than its words`, async () => {
        const { router } = stage();
        const app = appHearing();
        await router.push(inside(page.agent(`cnv_drafted`)));
        expect(router.currentRoute.value.fullPath).toBe(`${inside(page.agent(`cnv_drafted`))}?view=whole`);
        expect(app.opened()).toEqual([]);
    });

    it(`stays in the page for a page an agent showed, which the app opens here in either form`, async () => {
        const { router, embed } = stage();
        const app = appHearing();
        for (const path of [inside(page.agentPage(`cnv_1`, `a1b2c3d4e5`)), `/agents/cnv_1/pages/f6e5d4c3b2?sandbox=sbx_1`]) {
            expect(embed.open(path)).toBe(true);
            await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(path));
        }
        expect(app.opened()).toEqual([]);
    });

    it(`goes ahead in the page where the app hears no such message`, async () => {
        const { router } = stage();
        window.intenticNative = {};
        await router.push(inside(page.agent(`cnv_1`)));
        expect(router.currentRoute.value.fullPath).toBe(inside(page.agent(`cnv_1`)));
    });

    it(`lets every other screen land, and tells the app where the page now is in the form it reads`, async () => {
        const { router, history } = stage();
        const app = appHearing();
        await router.push(inside(page.account()));
        history.forward();
        await router.push(inside(page.sandboxSettings(`models`)));
        expect(router.currentRoute.value.fullPath).toBe(inside(page.sandboxSettings(`models`)));
        expect(app.told).toEqual([
            { kind: `routed`, path: `/settings?sandbox=sbx_1`, title: `Settings`, canGoBack: false },
            { kind: `routed`, path: `/sandbox/models?sandbox=sbx_1`, title: `Sandbox`, canGoBack: true },
        ]);
    });
});

describe(`the app asking for a step back`, () => {
    // Below the entry the app opened the page on lies what the app showed before: never the page's to step into.
    it(`steps back through the page's own history, and not below the entry the app opened`, () => {
        const { embed, history } = stage(3);
        history.forward();
        expect(embed.back()).toBe(true);
        expect(embed.back()).toBe(false);
        expect(history.at()).toBe(3);
    });

    it(`counts from where the app last opened a route in the page`, async () => {
        const { router, embed, history } = stage(3);
        await router.push(inside(page.account()));
        expect(embed.open(inside(page.sandboxSettings(`access`)))).toBe(true);
        // The open lands one entry up, and the page counts from there: no step back below it.
        await waitFor(() => expect(history.at()).toBe(4));
        expect(router.currentRoute.value.fullPath).toBe(inside(page.sandboxSettings(`access`)));
        expect(embed.back()).toBe(false);
        expect(history.at()).toBe(4);
    });

    // Drawn as Back's preview: a page said to have a step back kept the app from showing what Back would uncover.
    it(`tells the app there is none as the route it opened lands, and one again past it`, async () => {
        const { router, embed, history } = stage(3);
        await router.push(inside(page.account()));
        const app = appHearing();
        embed.open(inside(page.sandboxSettings(`access`)));
        await waitFor(() => expect(history.at()).toBe(4));
        history.forward();
        await router.push(inside(page.sandboxSettings(`models`)));
        expect(app.told).toEqual([
            { kind: `routed`, path: `/sandbox/access?sandbox=sbx_1`, title: `Sandbox`, canGoBack: false },
            { kind: `routed`, path: `/sandbox/models?sandbox=sbx_1`, title: `Sandbox`, canGoBack: true },
        ]);
    });

    // No route tells of a sheet's own entry, and the app asks for a step only where it was told there is one: with a sheet
    // up over the page it had opened, back closed the whole screen (2026-12-26).
    it(`tells the app of the step a sheet makes over the page it opened, and that it went with the sheet`, async () => {
        const { router, history } = stage(3);
        await router.push(inside(page.sandboxSettings(`models`)));
        const app = appHearing();
        const sheet = ref(false);
        const scope = effectScope();
        scope.run(() => useBackDismiss(sheet));
        const said = { kind: `routed`, path: `/sandbox/models?sandbox=sbx_1`, title: `Sandbox` } as const;

        sheet.value = true;
        history.forward();
        await waitFor(() => expect(app.told).toEqual([{ ...said, canGoBack: true }]));

        sheet.value = false;
        history.stepBack();
        await waitFor(() => expect(app.told).toEqual([{ ...said, canGoBack: true }, { ...said, canGoBack: false }]));
        scope.stop();
    });

    // The page stays warm between the app's screens: a file left with its menu open kept that menu, with that file's name,
    // over the next file the app asked for (2026-12-26).
    it(`closes every open sheet as the app shows another page`, async () => {
        const { router, embed } = stage(3);
        await router.push(inside(page.sandboxSettings(`models`)));
        const menu = ref(true);
        const rename = ref(true);
        const scope = effectScope();
        scope.run(() => {
            useBackDismiss(menu);
            useBackDismiss(rename);
        });

        expect(embed.open(`/sandbox/access`)).toBe(true);
        expect([menu.value, rename.value]).toEqual([false, false]);
        await waitFor(() => expect(router.currentRoute.value.path).toBe(`/sandbox/access`));
        scope.stop();
    });
});

describe(`a way back pressed on the page`, () => {
    it(`is the app's on the entry the app opened, and the page's own past it`, async () => {
        sessionStorage.setItem(`intentic.embed.back`, `app`);
        const { router, history } = stage(3);
        await router.push(inside(page.account()));
        const app = appHearing();
        router.back();
        expect(app.told).toEqual([{ kind: `back` }]);
        expect(router.currentRoute.value.fullPath).toBe(inside(page.account()));

        await router.push(inside(page.sandboxSettings()));
        history.forward();
        app.told.length = 0;
        router.back();
        await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(inside(page.account())));
        expect(app.told.filter((message) => message.kind === `back`)).toEqual([]);
    });

    it(`stays the page's in an app that never said it takes one`, async () => {
        const { router } = stage(3);
        await router.push(inside(page.account()));
        await router.push(inside(page.sandboxSettings()));
        const app = appHearing();
        router.back();
        await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(inside(page.account())));
        expect(app.told.filter((message) => message.kind === `back`)).toEqual([]);
    });
});

it(`says with a route that its screen is still to be drawn, to an app that waits for it`, async () => {
    sessionStorage.setItem(`intentic.embed.back`, `app`);
    const { router } = stage();
    const posted: string[] = [];
    window.intenticNative = { postMessage: (message) => void posted.push(message) };
    await router.push(inside(page.account()));
    expect(JSON.parse(posted[0] ?? ``)).toEqual({
        kind: `routed`,
        path: `/settings?sandbox=sbx_1`,
        title: `Settings`,
        canGoBack: false,
        later: true,
    });
});

describe(`the phone's language and text size`, () => {
    afterEach(() => {
        localStorage.clear();
        Object.defineProperty(globalThis.navigator, `languages`, { value: [`en`], configurable: true });
        window.dispatchEvent(new Event(`languagechange`));
    });

    it(`are worn over what is stored, and followed while the page stays warm`, async () => {
        await setLocale(`de`);
        useTextSize().setTextSize(`large`);
        stage();
        await waitFor(() => expect(activeLocale.value).toBe(`en`));
        expect(useTextSize().textSize.value).toBe(`compact`);

        Object.defineProperty(globalThis.navigator, `languages`, { value: [`pl-PL`], configurable: true });
        window.dispatchEvent(new Event(`languagechange`));
        await waitFor(() => expect(activeLocale.value).toBe(`pl`));
    });
});

describe(`the bar the app draws over the page`, () => {
    // Each case's `stage` installed a page of its own over the one bar, and each says the head: the repeats are theirs.
    const heads = (told: readonly NativeMessage[]) => {
        const said = told.filter((message) => message.kind === `head`);
        return said.filter((head, index) => JSON.stringify(head) !== JSON.stringify(said[index - 1]));
    };

    it(`wears the first head's name, follows it, and goes for a screen with a bar of its own`, async () => {
        sessionStorage.setItem(`intentic.embed.back`, `app`);
        const { embed } = stage();
        const app = appHearing();
        const title = ref(`Usage`);
        const shown = nativePageBar.offer(() => title.value);
        const inner = nativePageBar.offer(() => `This month`);
        await nextTick();
        expect(heads(app.told)).toEqual([]);
        expect(nativePageBar.up.value).toBe(false);

        embed.setBar(true);
        await nextTick();
        expect(shown.held.value).toBe(true);
        expect(inner.held.value).toBe(false);
        title.value = `Spending`;
        await nextTick();
        shown.withdraw();
        await nextTick();
        const screen = effectScope();
        const standing = ref(true);
        screen.run(() => useOwnBar(() => standing.value));
        await nextTick();
        standing.value = false;
        await nextTick();
        standing.value = true;
        await nextTick();
        expect(heads(app.told)).toEqual([
            { kind: `head`, title: `Usage`, own: false },
            { kind: `head`, title: `Spending`, own: false },
            { kind: `head`, title: `This month`, own: false },
            { kind: `head`, title: `This month`, own: true },
            { kind: `head`, title: `This month`, own: false },
            { kind: `head`, title: `This month`, own: true },
        ]);
        screen.stop();
        await nextTick();
        expect(heads(app.told).at(-1)).toEqual({ kind: `head`, title: `This month`, own: false });
        inner.withdraw();
        embed.setBar(false);
    });

    // The app forgets the last page's name as it opens another, so a page with the same one still says it.
    it(`is told the head again once a page has landed`, async () => {
        sessionStorage.setItem(`intentic.embed.back`, `app`);
        const { router, embed } = stage();
        const app = appHearing();
        const head = nativePageBar.offer(() => `Account`);
        embed.setBar(true);
        await nextTick();
        app.told.length = 0;
        await router.push(inside(page.account()));
        await nextTick();
        expect(app.told.map((message) => message.kind)).toEqual([`routed`, `head`]);
        head.withdraw();
        embed.setBar(false);
    });
});

describe(`the app opening a route in the page`, () => {
    it(`refuses its own screens and anything that is not a path on this origin`, () => {
        const { embed } = stage();
        appHearing();
        for (const path of [inside(page.agents()), inside(page.chat()), `/agents/cnv_1`, `/login`, `//evil.example/x`, `https://evil.example/`, ``]) {
            expect(embed.open(path)).toBe(false);
        }
    });
});

describe(`the look the app hands over`, () => {
    it(`is worn over the reader's own choice, stored nowhere but the tab, and refused when it is not a look`, () => {
        useTheme().set(`light`);
        const { embed } = stage();
        expect(embed.setLook(`dark`)).toBe(true);
        expect(useTheme().scheme.value).toBe(`dark`);
        expect(useSkin().skin.value).toBe(`sanctum`);
        expect(useTheme().choice.value).toBe(`light`);
        expect(sessionStorage.getItem(`intentic.embed.look`)).toBe(`dark`);
        expect(embed.setLook(`blue`)).toBe(false);
        expect(useTheme().handed.value).toBe(`dark`);
    });

    it(`is the one the address named, worn from the moment the router is installed`, () => {
        sessionStorage.setItem(`intentic.embed.look`, `dark`);
        stage();
        expect(useTheme().handed.value).toBe(`dark`);
        expect(useSkin().handed.value).toBe(`sanctum`);
    });
});

describe(`a daemon session the app hands over`, () => {
    const session = { token: `jwt.from.the.app`, expiresAt: Date.now() + 86_400_000, email: `ada@example.com` };

    it(`is kept for the sandbox it names`, () => {
        const { embed, adopted } = stage();
        expect(embed.adoptSession(`sbx_1`, session)).toBe(true);
        expect(adopted).toEqual([[`sbx_1`, session]]);
    });

    it(`is refused when it is spent, malformed or names no sandbox`, () => {
        const { embed, adopted } = stage();
        expect(embed.adoptSession(`sbx_1`, { ...session, expiresAt: Date.now() - 1 })).toBe(false);
        // SAFETY: deliberately not a session, as Kotlin could hand over.
        expect(embed.adoptSession(`sbx_1`, { token: `t` } as DaemonSession)).toBe(false);
        expect(embed.adoptSession(``, session)).toBe(false);
        expect(adopted).toEqual([]);
    });
});

// Pressed on the notification the app shows while a call is on: the app ends its own half when the page holds none.
it(`hangs up the call the page holds, and says when it holds none`, () => {
    const { embed } = stage();
    expect(embed.hangUp()).toBe(false);
    const hangUp = jest.fn();
    const letGo = onNativeHangUp(hangUp);
    expect(embed.hangUp()).toBe(true);
    expect(hangUp).toHaveBeenCalledTimes(1);
    letGo();
    expect(embed.hangUp()).toBe(false);
});
