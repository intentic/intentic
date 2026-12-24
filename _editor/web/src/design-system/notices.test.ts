import { type NoticeModel, rankNotices } from "@intentic/ui/notice";
import { noticeFrom } from "@intentic/ui/async";

/* The two halves of "one voice per problem": what a caught thing turns into, and which of several the user reads first. */

const notice = (tone: NoticeModel[`tone`], title: string, key?: string): NoticeModel => ({ tone, title, key });

describe(`noticeFrom`, () => {
    it(`leads with the app's sentence and keeps the caught message as evidence`, () => {
        // path-literals: content, the OS's own error text, quoted as the kernel emits it, not a path this test builds.
        const built = noticeFrom(new Error(`EACCES: permission denied, open '/work/.env'`), `Couldn't save your changes.`);
        expect(built.title).toBe(`Couldn't save your changes.`);
        expect(built.detail).toBe(`EACCES: permission denied, open '/work/.env'`);
        expect(built.tone).toBe(`danger`);
    });

    it(`drops a detail that only repeats the title`, () => {
        expect(noticeFrom(new Error(`Couldn't save your changes.`), `Couldn't save your changes.`).detail).toBeUndefined();
    });
});

describe(`rankNotices`, () => {
    it(`puts the worst first, whatever order the view raised them in`, () => {
        const ranked = rankNotices([notice(`info`, `Reconnecting…`), notice(`danger`, `Couldn't save.`), notice(`warning`, `Read-only.`)]);
        expect(ranked.map((entry) => entry.title)).toEqual([`Couldn't save.`, `Read-only.`, `Reconnecting…`]);
    });

    it(`keeps the richer copy when a barer one follows it`, () => {
        const rich: NoticeModel = { tone: `danger`, title: `Couldn't push.`, detail: `non-fast-forward`, key: `push` };
        const bare: NoticeModel = { tone: `danger`, title: `Couldn't push.`, key: `push` };
        expect(rankNotices([rich, bare])[0]?.detail).toBe(`non-fast-forward`);
    });

    it(`tells apart failures a shared key says are different problems`, () => {
        const ranked = rankNotices([notice(`danger`, `Couldn't reach it.`, `agents`), notice(`danger`, `Couldn't reach it.`, `changes`)]);
        expect(ranked).toHaveLength(2);
    });
});
