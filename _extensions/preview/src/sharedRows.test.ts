import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import { outboxEntries, sharedRows, updatable, urlOf } from "./sharedRows";
import type { ShareLink, ShareLinksList } from "./useShareLinks";

const link = (id: string, createdAt: number, state: ShareLink[`state`] = `live`): ShareLink =>
    ({ id, title: id, source: { kind: `file`, path: `${id}.md` }, url: `https://s/${id}`, state, createdAt }) as ShareLink;
const links = (...each: ShareLink[]): ShareLinksList => ({ available: true, links: each });
const page = (id: string, sharedAt: number): SharedConversation => ({ id, conversationId: `c`, title: id, sharedAt, url: `https://o/share/${id}/` }) as SharedConversation;
const port = (number: number, forwarded: boolean): PortSummary => ({ port: number, forwarded, title: `vite`, previewUrl: forwarded ? `https://port` : undefined }) as PortSummary;

const outbox: PublicList = {
    url: `https://o`,
    files: [
        { path: `report.pdf`, size: 10, modifiedAt: 3, url: `https://o/report.pdf` },
        { path: `site/index.html`, size: 5, modifiedAt: 4, url: `https://o/site/index.html` },
        { path: `site/js/app.js`, size: 7, modifiedAt: 8, url: `https://o/site/js/app.js` },
        { path: `site/.env`, size: 1, modifiedAt: 2, blocked: `a hidden name` },
    ],
};

describe(`public/ as the list draws it`, () => {
    it(`is one entry per name at its top, a folder's files counted and its refused ones named`, () => {
        expect(outboxEntries(outbox)).toEqual([
            { path: `report.pdf`, folder: false, url: `https://o/report.pdf`, files: 1, bytes: 10, modifiedAt: 3, blocked: [] },
            { path: `site`, folder: true, url: `https://o/site/`, files: 3, bytes: 13, modifiedAt: 8, blocked: [{ path: `site/.env`, why: `a hidden name` }] },
        ]);
    });

    it(`has no address on a sandbox that has none`, () => {
        expect(outboxEntries({ files: outbox.files.map(({ url: _url, ...file }) => file) }).map((entry) => entry.url)).toEqual([undefined, undefined]);
    });
});

describe(`everything shared, one list`, () => {
    it(`holds snapshots, pages, public/ and forwarded apps, newest first, an app first of all`, () => {
        const rows = sharedRows({
            links: links(link(`l1`, 5), link(`gone`, 9, `removed`)),
            pages: [page(`p1`, 6)],
            outbox,
            ports: [port(5173, true), port(8080, false)],
        });
        expect(rows.map((row) => row.key)).toEqual([`app:5173`, `outbox:site`, `page:p1`, `link:l1`, `outbox:report.pdf`]);
    });

    it(`is empty with nothing read yet`, () => {
        expect(sharedRows({ links: undefined, pages: undefined, outbox: undefined, ports: undefined })).toEqual([]);
    });

    it(`updates what has a source to take again, and copies only an address that still opens`, () => {
        const [app, , pageRow, linkRow, file] = sharedRows({ links: links(link(`l1`, 5)), pages: [page(`p1`, 6)], outbox, ports: [port(5173, true)] });
        expect([app, pageRow, linkRow, file].map((row) => row !== undefined && updatable(row))).toEqual([false, true, true, false]);
        const [held] = sharedRows({ links: links(link(`h`, 1, `held`)), pages: [], outbox: undefined, ports: [] });
        const [expired] = sharedRows({ links: links(link(`e`, 1, `expired`)), pages: [], outbox: undefined, ports: [] });
        expect(held !== undefined && updatable(held)).toBe(false);
        expect(expired === undefined ? `none` : urlOf(expired)).toBeUndefined();
        expect(app === undefined ? `none` : urlOf(app)).toBe(`https://port`);
    });
});
