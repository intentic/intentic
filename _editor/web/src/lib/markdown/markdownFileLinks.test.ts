import "@intentic/testing/dom";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
// Needs jsdom: the linkifier and DOMPurify require a real document. Asserted end-to-end through renderMarkdown since
// the order (parse, sanitize, then linkify) is what's pinned.

import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { treeCache, treeCacheModule } from "../../testing/treeCache";

// The container-root lookup reads the workspace-tree query: a real cache, seeded under the explorer's own key.
jest.doMock("../queryPersistence", treeCacheModule);
const { workspaceTreeKeyFor } = await import("../files/workspaceTreeCache");
const seed = (tree: { root: string; tree: unknown[] }, agent?: string): void => {
    treeCache.setQueryData(workspaceTreeKeyFor({ agent }), tree);
};

const { fileLinkDecorator, renderMarkdown } = await import("./renderMarkdown");
const { nameShownPictures } = await import("./namedPictures");
const { renderMarkdown: renderEngine } = await import("@intentic/ui/markdown");

// A previewed file renders through the kit's <Markdown> with the app's decorator, the only surface that knows a
// directory to resolve against.
const renderIn = (dir: string, source: string): string => renderEngine(source, fileLinkDecorator({ dir }));

// With no route to read, a link is made inside the sandbox opened last (lib/routes/links.ts `here`).
const BOX = `a1b2c3d4e5f6`;
const fileHref = (path: string, agent?: string): string => insidePath(BOX, page.workspace(path, { query: { agent } }));

beforeEach(() => {
    treeCache.clear();
    activeSandboxId.value = BOX;
});

const rendered = (html: string): HTMLElement => {
    const holder = document.createElement(`div`);
    holder.innerHTML = html;
    return holder;
};
const anchorOf = (html: string): HTMLAnchorElement | null => rendered(html).querySelector(`a`);
// The rendered anchor for `path`, or undefined.
const linkTo = (html: string, path: string): HTMLAnchorElement | undefined =>
    rendered(html).querySelector<HTMLAnchorElement>(`a[data-file="${path}"]`) ?? undefined;
const file = (path: string) => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type: `file` });
const renderAs = (agent: string, source: string): string => renderEngine(source, fileLinkDecorator({ agent }));

// Each way a file is named, and what the link to it says: the path, the line, and the words shown.
it.each([
    [`Fixed it in src/foo.ts:42 today.`, `src/foo.ts`, `42`, `foo.ts:42`],
    ["See the `src/chat/useChat.ts` singleton.", `src/chat/useChat.ts`, undefined, `useChat.ts`],
    [`src/foo.ts(42,7)`, `src/foo.ts`, `42`, `foo.ts:42`],
    [`[the config](src/foo.ts#L42-L58)`, `src/foo.ts`, `42`, `the config`],
    [`[the config](./src/foo.ts:42)`, `src/foo.ts`, `42`, `the config`],
    [`[the plan](docs/My%20plan.md)`, `docs/My plan.md`, undefined, `the plan`],
    // The way the container sees files.
    [`crashed at /work/src/foo.ts:7`, `src/foo.ts`, `7`, `foo.ts:7`],
    [`[the plan](file:///work/docs/plan.md)`, `docs/plan.md`, undefined, `the plan`],
    [`[the plan](sandbox:/work/docs/plan.md)`, `docs/plan.md`, undefined, `the plan`],
    // Our own address written out in full: as it is now, before frames, and in Home's frame.
    [`[the plan](${window.location.origin}${fileHref(`docs/plan.md`)}#L12)`, `docs/plan.md`, `12`, `the plan`],
    [`[the plan](${window.location.origin}/workspace/docs/plan.md#L12)`, `docs/plan.md`, `12`, `the plan`],
    [`[the plan](${window.location.origin}/home/${BOX}/workspace/docs/plan.md)`, `docs/plan.md`, undefined, `the plan`],
])(`links %j to %s`, (source, path, line, shown) => {
    const link = linkTo(renderMarkdown(source), path);
    expect([link?.getAttribute(`href`), link?.dataset[`line`], link?.textContent, link?.getAttribute(`target`)]).toEqual([
        fileHref(path),
        line,
        shown,
        null,
    ]);
    // A conversation's copy is carried in the href, so a new tab lands in the same tree, and for the click handler.
    const scoped = linkTo(renderAs(`c-1`, source), path);
    expect([scoped?.getAttribute(`href`), scoped?.dataset[`agent`]]).toEqual([fileHref(path, `c-1`), `c-1`]);
});

it.each([`thrown from /usr/lib/node.js:120`, "```ts\nimport x from 'src/foo.ts';\n```", `[the log](/tmp/out.log)`])(
    `leads nowhere from %j`,
    (source) => {
        expect(rendered(renderMarkdown(source)).querySelector(`a[href]`)).toBeNull();
    },
);

it(`sends an outbound link to its own tab so following it can't tear the chat down, and keeps a page of the app in place`, () => {
    const out = anchorOf(renderMarkdown(`see [elsewhere](https://example.com/workspace/docs/plan.md)`));
    expect([out?.target, out?.rel, out?.dataset[`file`]]).toEqual([`_blank`, `noopener noreferrer`, undefined]);
    const settings = insidePath(BOX, page.sandboxSettings());
    expect(anchorOf(renderMarkdown(`[settings](${settings})`))?.getAttribute(`href`)).toBe(settings);
});

it(`still strips active markup: linkifying must not reopen the sanitizer's hole`, () => {
    const html = renderMarkdown(`<img src=x onerror="alert(1)"> and src/foo.ts`);
    expect([html.includes(`onerror`), anchorOf(html)?.dataset[`file`]]).toEqual([false, `src/foo.ts`]);
});

// Resolved at render time so the href is the real file too, since middle-click and "copy link address" must land where a
// plain click does.
it(`points an abbreviated mention at the file it names, in the copy the words are about`, () => {
    seed({ root: WORKSPACE_ROOT, tree: [file(`intentic/_hosts/installer/bib-config.toml`)] }, `c-1`);
    seed({ root: WORKSPACE_ROOT, tree: [file(`elsewhere/installer/bib-config.toml`)] });
    const words = "Now `installer/bib-config.toml:3`.";
    expect(anchorOf(renderAs(`c-1`, words))?.getAttribute(`href`)).toBe(fileHref(`intentic/_hosts/installer/bib-config.toml`, `c-1`));
    expect(anchorOf(renderMarkdown(words))?.getAttribute(`href`)).toBe(fileHref(`elsewhere/installer/bib-config.toml`));
});

// Unlike agent prose (always workspace-root-relative), a previewed file names its neighbours relative to itself.
it.each([
    [`docs/`, `see [b](./b.md)`, `docs/b.md`],
    [`docs/`, `see docs/deep/c.md`, `docs/docs/deep/c.md`],
    [`docs/guides/`, `[root](../../README.md)`, `README.md`],
    [``, `[arch](./ARCHITECTURE.md)`, `ARCHITECTURE.md`],
    [`docs/`, `/work/src/foo.ts`, `src/foo.ts`],
])(`in a document of %j, reads %j as %s`, (dir, source, path) => {
    expect(anchorOf(renderIn(dir, source))?.dataset[`file`]).toBe(path);
});

describe(`a picture the conversation's tools showed, named bare`, () => {
    const SHOT = `${STATE_DIR}/records/artifacts/browser/shot-apply.png`;

    it(`links inline code naming it to that picture, in the copy the words are about`, () => {
        nameShownPictures(`agent-a`, [SHOT]);
        const anchor = linkTo(renderMarkdown(`Screenshot: \`shot-apply.png\`: the card`, `agent-a`), SHOT);
        expect(anchor?.textContent).toBe(`shot-apply.png`);
        // Another conversation never showed it, so the same name stays a word there.
        expect(linkTo(renderMarkdown(`\`shot-apply.png\``, `agent-b`), SHOT)).toBeUndefined();
    });

    it(`leaves the name alone in running prose, and any name its tools never showed`, () => {
        nameShownPictures(`agent-a`, [SHOT]);
        expect(linkTo(renderMarkdown(`see shot-apply.png above`, `agent-a`), SHOT)).toBeUndefined();
        expect(renderMarkdown(`\`other.png\``, `agent-a`)).not.toContain(`md-file-link`);
    });
});

// What a message is known to name, found on the daemon as its turn ended (TranscriptRow.artifacts).
describe(`an artifact the message is known to name`, () => {
    const REPORT = `${STATE_DIR}/records/artifacts/blood-port/cut-over.md`;
    const renderNamed = (source: string, ...names: { name: string; path: string }[]): string =>
        renderEngine(source, fileLinkDecorator({ agent: `c-1`, artifacts: names }));

    it(`links the name to that file however short it is, in a link and in inline code`, () => {
        const named = { name: `cut-over.md`, path: REPORT };
        expect(linkTo(renderNamed(`the [plan](cut-over.md#L12)`, named), REPORT)?.dataset[`line`]).toBe(`12`);
        expect(linkTo(renderNamed("the `cut-over.md`", named), REPORT)?.textContent).toBe(`cut-over.md`);
        expect(linkTo(renderNamed(`see blood-port/cut-over.md`, { name: `blood-port/cut-over.md`, path: REPORT }), REPORT)?.textContent).toBe(
            `cut-over.md`,
        );
    });

    it(`links a folder and a name with spaces, which nothing else would`, () => {
        const folder = `${STATE_DIR}/records/artifacts/blood-port`;
        expect(linkTo(renderNamed("In `blood-port/`.", { name: `blood-port`, path: folder }), folder)?.textContent).toBe(`blood-port/`);
        const spaced = `${STATE_DIR}/records/artifacts/plans/My plan.pdf`;
        expect(linkTo(renderNamed("In `plans/My plan.pdf`.", { name: `plans/My plan.pdf`, path: spaced }), spaced)?.textContent).toBe(`My plan.pdf`);
    });

    it(`beats a same-named file of the code`, () => {
        seed(
            {
                root: WORKSPACE_ROOT,
                tree: [{ name: `docs`, path: `docs`, type: `dir`, children: [{ name: `cut-over.md`, path: `docs/cut-over.md`, type: `file` }] }],
            },
            `c-1`,
        );
        expect(linkTo(renderNamed("`blood-port/cut-over.md`", { name: `blood-port/cut-over.md`, path: REPORT }), REPORT)).toEqual(expect.any(Object));
    });

    it(`leaves the name alone in running prose and in a message that does not name it`, () => {
        expect(renderNamed(`the cut-over.md above`, { name: `cut-over.md`, path: REPORT })).not.toContain(`md-file-link`);
        expect(renderMarkdown("the `cut-over.md`", `c-1`)).not.toContain(`md-file-link`);
    });

    it(`links a path that spells the folder out without being told`, () => {
        expect(
            linkTo(renderMarkdown(`In \`/work/${STATE_DIR}/records/artifacts/blood-port/\`.`), `${STATE_DIR}/records/artifacts/blood-port`),
        ).toEqual(expect.any(Object));
    });
});
