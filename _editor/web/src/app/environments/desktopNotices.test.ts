import "@intentic/testing/dom";
import { desktopBadgeLink, desktopNoticeLink } from "./desktopNotices";

// The links the desktop app reads its notifications and its icon's mark off (setup_link.rs drops one out of shape
// whole, so each is held to the app's shape here, where it is built).

const params = (link: string): Record<string, string> => Object.fromEntries(new URL(link).searchParams);

describe(`the badge link`, () => {
    it(`carries the mark, the count for an ask alone, the images and the open sandbox, each text on one bounded line`, () => {
        const link = desktopBadgeLink({
            mark: `asks`,
            count: 3,
            tooltip: `3 need\nyou`,
            icon: `iVBOR-w_`,
            overlay: `iVBORxx`,
            sandbox: { id: `sbx_1-a`, name: `Game\nserver` },
        });
        expect(new URL(link).host).toBe(`badge`);
        expect(params(link)).toEqual({
            mark: `asks`,
            count: `3`,
            tooltip: `3 need you`,
            icon: `iVBOR-w_`,
            overlay: `iVBORxx`,
            sandbox: `sbx_1-a`,
            name: `Game server`,
        });
        expect(params(desktopBadgeLink({ mark: `working`, count: 2, tooltip: `  ` }))).toEqual({ mark: `working` });
        expect(Array.from(params(desktopBadgeLink({ mark: `done`, count: 0, tooltip: `ż`.repeat(150) }))[`tooltip`] ?? ``)).toHaveLength(100);
    });

    it.each([``, `../box`, `a b`, `x`.repeat(65)])(`drops the sandbox id %j the app could not take, and its name with it`, (id) => {
        expect(params(desktopBadgeLink({ mark: `none`, count: 0, sandbox: { id, name: `Box` } }))).toEqual({ mark: `none` });
    });
});

describe(`the notification link`, () => {
    it(`carries what the app shows and where a press goes`, () => {
        const link = desktopNoticeLink({
            key: `asks:sbx/a1`,
            kind: `asks`,
            title: `Fix the login`,
            body: `Needs you · Permission`,
            path: `/?sandbox=sbx&conversation=a1`,
            silent: true,
        });
        expect(new URL(link).host).toBe(`notice`);
        expect(params(link)).toEqual({
            do: `show`,
            key: `asks:sbx/a1`,
            kind: `asks`,
            title: `Fix the login`,
            body: `Needs you · Permission`,
            path: `/?sandbox=sbx&conversation=a1`,
            silent: `1`,
        });
    });

    it.each([`//evil.example`, `https://evil.example`, `agents`, `/\\evil`])(`drops the route %s, which is not the page's own`, (path) => {
        expect(params(desktopNoticeLink({ key: `k`, kind: `finished`, title: `T`, body: `\n`, path, silent: false }))).toEqual({
            do: `show`,
            key: `k`,
            kind: `finished`,
            title: `T`,
        });
    });

    it(`never sends an empty title, and holds each line to what the app takes`, () => {
        expect(params(desktopNoticeLink({ key: `k`, kind: `asks`, title: ` `, silent: false }))[`title`]).toBe(`Intentic`);
        const long = params(desktopNoticeLink({ key: `k`.repeat(300), kind: `asks`, title: `t`.repeat(300), body: `b`.repeat(500), silent: false }));
        expect([`key`, `title`, `body`].map((name) => long[name]?.length)).toEqual([200, 200, 400]);
    });
});
