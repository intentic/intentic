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

// The rendered anchor for `path`, or undefined; parsed from the HTML so assertions read as DOM shape, not string
// matching.
const linkTo = (html: string, path: string): HTMLAnchorElement | undefined => {
    const holder = document.createElement(`div`);
    holder.innerHTML = html;
    return holder.querySelector<HTMLAnchorElement>(`a[data-file="${path}"]`) ?? undefined;
};

describe(`file mentions in agent prose`, () => {
    it(`linkifies a bare path, carrying the workspace route and the line`, () => {
        const link = linkTo(renderMarkdown(`Fixed it in src/foo.ts:42 today.`), `src/foo.ts`);
        expect(link?.textContent).toBe(`foo.ts:42`);
        expect(link?.getAttribute(`title`)).toBe(`src/foo.ts:42`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`src/foo.ts`));
        expect(link?.dataset[`line`]).toBe(`42`);
        expect(link?.classList.contains(`md-file-link`)).toBe(true);
    });

    it(`linkifies a path in backticks: the form agents reach for most`, () => {
        const html = renderMarkdown("See the `src/chat/useChat.ts` singleton.");
        const link = linkTo(html, `src/chat/useChat.ts`);
        expect(link?.closest(`code`)).not.toBeNull();
    });

    it(`reads the line off whichever notation the reference arrived in`, () => {
        const forms = [`src/foo.ts:42`, `src/foo.ts(42,7)`, `[the config](src/foo.ts#L42)`, `[the config](src/foo.ts#L42-L58)`];
        for (const form of forms) {
            expect(linkTo(renderMarkdown(form), `src/foo.ts`)?.dataset[`line`]).toBe(`42`);
        }
    });

    it(`shows a deep path by its filename: the sentence stays readable, the link still lands`, () => {
        const link = linkTo(
            renderMarkdown(`gone from _editor/web/src/pages/workspace/WorkspaceDesktop.vue:640`),
            `_editor/web/src/pages/workspace/WorkspaceDesktop.vue`,
        );
        expect(link?.textContent).toBe(`WorkspaceDesktop.vue:640`);
        expect(link?.getAttribute(`title`)).toBe(`_editor/web/src/pages/workspace/WorkspaceDesktop.vue:640`);
    });

    it(`retargets a relative markdown link at the workspace route, line tail and all`, () => {
        const link = linkTo(renderMarkdown(`[the config](./src/foo.ts:42)`), `src/foo.ts`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`src/foo.ts`));
        expect(link?.dataset[`line`]).toBe(`42`);
    });

    it(`keeps the prose as the link text when markdown named the file`, () => {
        const link = linkTo(renderMarkdown(`[the config](src/foo.ts)`), `src/foo.ts`);
        expect(link?.textContent).toBe(`the config`);
        expect(link?.getAttribute(`title`)).toBe(`src/foo.ts`);
    });

    it(`maps an absolute container path back to the workspace-relative one`, () => {
        seed({ root: WORKSPACE_ROOT, tree: [] });
        expect(linkTo(renderMarkdown(`crashed at /work/src/foo.ts:7`), `src/foo.ts`)?.dataset[`line`]).toBe(`7`);
    });

    it(`leaves a path outside the workspace as plain text`, () => {
        seed({ root: WORKSPACE_ROOT, tree: [] });
        const html = renderMarkdown(`thrown from /usr/lib/node.js:120`);
        expect(html).toContain(`/usr/lib/node.js:120`);
        expect(html).not.toContain(`md-file-link`);
    });

    // Resolved at render time so the href is the real file too, since middle-click and "copy link address" must land
    // where a plain click does. An unmatched reference keeps its literal href and resolves daemon-side on click
    // instead.
    it(`points an abbreviated mention at the file it names`, () => {
        seed({
                root: WORKSPACE_ROOT,
                tree: [
                    {
                        name: `_apps`,
                        path: `_apps`,
                        type: `dir`,
                        children: [
                            {
                                name: `pages`,
                                path: `_apps/pages`,
                                type: `dir`,
                                children: [{ name: `Foo.vue`, path: `_apps/pages/Foo.vue`, type: `file` }],
                            },
                        ],
                    },
                ],
            });
        const link = linkTo(renderMarkdown(`gone from pages/Foo.vue:3`), `_apps/pages/Foo.vue`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`_apps/pages/Foo.vue`));
        expect(link?.dataset[`line`]).toBe(`3`);
        expect(link?.textContent).toBe(`Foo.vue:3`);
    });

    it(`never linkifies inside a fenced code block`, () => {
        const html = renderMarkdown("```ts\nimport x from 'src/foo.ts';\n```");
        expect(html).not.toContain(`md-file-link`);
    });

    it(`sends an outbound link to its own tab so following it can't tear the chat down`, () => {
        const holder = document.createElement(`div`);
        holder.innerHTML = renderMarkdown(`see [the docs](https://example.com/guide.html)`);
        const link = holder.querySelector(`a`);
        expect(link?.getAttribute(`target`)).toBe(`_blank`);
        expect(link?.getAttribute(`rel`)).toBe(`noopener noreferrer`);
        expect(link?.classList.contains(`md-file-link`)).toBe(false);
    });

    it(`still strips active markup: linkifying must not reopen the sanitizer's hole`, () => {
        const html = renderMarkdown(`<img src=x onerror="alert(1)"> and src/foo.ts`);
        expect(html).not.toContain(`onerror`);
        expect(html).toContain(`md-file-link`);
    });
});

// A previewed file resolves neighbours relative to itself, unlike agent prose (always workspace-root-relative);
// resolving it wrong is worse than not linking, since the click lands on the wrong file.
describe(`references inside a previewed document`, () => {
    it(`resolves a relative reference against the document's own directory`, () => {
        const html = renderIn(`docs/`, `see [b](./b.md) and docs/deep/c.md`);
        expect(linkTo(html, `docs/b.md`)).toEqual(expect.any(Object));
        expect(linkTo(html, `docs/docs/deep/c.md`)).toEqual(expect.any(Object));
    });

    it(`walks ../ back up out of the document's directory`, () => {
        expect(linkTo(renderIn(`docs/guides/`, `[root](../../README.md)`), `README.md`)).toEqual(expect.any(Object));
    });

    it(`leaves a root-level document's references alone`, () => {
        expect(linkTo(renderIn(``, `[arch](./ARCHITECTURE.md)`), `ARCHITECTURE.md`)).toEqual(expect.any(Object));
    });

    it(`does not re-root an absolute container path against the document`, () => {
        seed({ root: WORKSPACE_ROOT, tree: [] });
        expect(linkTo(renderIn(`docs/`, `/work/src/foo.ts`), `src/foo.ts`)).toEqual(expect.any(Object));
    });
});

describe(`links into a conversation's own copy of the workspace`, () => {
    const renderAs = (agent: string, source: string): string => renderEngine(source, fileLinkDecorator({ agent }));

    it(`carries the conversation in the href, so a new tab lands in the same tree`, () => {
        const link = linkTo(renderAs(`c-1`, `Fixed it in src/foo.ts:42 today.`), `src/foo.ts`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`src/foo.ts`, `c-1`));
        // The click handler reads the dataset; the href covers browser-native gestures instead.
        expect(link?.dataset[`agent`]).toBe(`c-1`);
        expect(link?.dataset[`line`]).toBe(`42`);
    });

    it(`resolves a conversation's mention in its own copy, not in the one on screen`, () => {
        const file = (path: string) => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type: `file` });
        const nested = (...paths: string[]) => {
            // Flat is enough here: the resolver indexes files wherever they sit in the tree.
            return { root: WORKSPACE_ROOT, tree: paths.map(file) };
        };
        // A file only the conversation's checkout has, and a same-tailed one only the shared tree has.
        seed(nested(`intentic/_hosts/installer/bib-config.toml`), `c-1`);
        seed(nested(`elsewhere/installer/bib-config.toml`));
        expect(linkTo(renderAs(`c-1`, "Now `installer/bib-config.toml`."), `intentic/_hosts/installer/bib-config.toml`)).toEqual(expect.any(Object));
        expect(linkTo(renderMarkdown("Now `installer/bib-config.toml`."), `elsewhere/installer/bib-config.toml`)).toEqual(expect.any(Object));
    });

    it(`leaves a shared conversation's links unscoped, so nothing changes for them`, () => {
        const link = linkTo(renderMarkdown(`Fixed it in src/foo.ts today.`), `src/foo.ts`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`src/foo.ts`));
        expect(link?.dataset[`agent`]).toBeUndefined();
    });

    it(`unwraps our OWN address written out in full, instead of treating it as another website`, () => {
        const link = linkTo(renderMarkdown(`[the plan](${window.location.origin}${fileHref(`docs/plan.md`)}#L12)`), `docs/plan.md`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`docs/plan.md`));
        expect(link?.getAttribute(`target`)).toBeNull();
        expect(link?.dataset[`line`]).toBe(`12`);
    });

    it(`unwraps one written in the form addresses had before frames, and one of Home's frame, the same way`, () => {
        const before = linkTo(renderMarkdown(`[the plan](${window.location.origin}/workspace/docs/plan.md#L12)`), `docs/plan.md`);
        expect([before?.getAttribute(`href`), before?.dataset[`line`]]).toEqual([fileHref(`docs/plan.md`), `12`]);
        const home = `${window.location.origin}/home/${BOX}/workspace/docs/plan.md`;
        expect(linkTo(renderMarkdown(`[the plan](${home})`), `docs/plan.md`)?.getAttribute(`href`)).toBe(fileHref(`docs/plan.md`));
    });

    it(`scopes an unwrapped full address the same way a bare path is scoped`, () => {
        const link = linkTo(renderAs(`c-1`, `[the plan](${window.location.origin}/workspace/docs/plan.md)`), `docs/plan.md`);
        expect(link?.getAttribute(`href`)).toBe(fileHref(`docs/plan.md`, `c-1`));
    });

    it(`still sends a genuinely external address to its own tab`, () => {
        const holder = document.createElement(`div`);
        holder.innerHTML = renderMarkdown(`see [elsewhere](https://example.com/workspace/docs/plan.md)`);
        const link = holder.querySelector(`a`);
        expect(link?.getAttribute(`target`)).toBe(`_blank`);
        expect(link?.classList.contains(`md-file-link`)).toBe(false);
    });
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
    const renderNamed = (source: string, ...names: { name: string; path: string }[]): string => renderEngine(source, fileLinkDecorator({ agent: `c-1`, artifacts: names }));

    it(`links the name to that file however short it is, in a link and in inline code`, () => {
        const named = { name: `cut-over.md`, path: REPORT };
        expect(linkTo(renderNamed(`the [plan](cut-over.md#L12)`, named), REPORT)?.dataset[`line`]).toBe(`12`);
        expect(linkTo(renderNamed("the `cut-over.md`", named), REPORT)?.textContent).toBe(`cut-over.md`);
        expect(linkTo(renderNamed(`see blood-port/cut-over.md`, { name: `blood-port/cut-over.md`, path: REPORT }), REPORT)?.textContent).toBe(`cut-over.md`);
    });

    it(`links a folder and a name with spaces, which nothing else would`, () => {
        const folder = `${STATE_DIR}/records/artifacts/blood-port`;
        expect(linkTo(renderNamed("In `blood-port/`.", { name: `blood-port`, path: folder }), folder)?.textContent).toBe(`blood-port/`);
        const spaced = `${STATE_DIR}/records/artifacts/plans/My plan.pdf`;
        expect(linkTo(renderNamed("In `plans/My plan.pdf`.", { name: `plans/My plan.pdf`, path: spaced }), spaced)?.textContent).toBe(`My plan.pdf`);
    });

    it(`beats a same-named file of the code`, () => {
        seed({ root: WORKSPACE_ROOT, tree: [{ name: `docs`, path: `docs`, type: `dir`, children: [{ name: `cut-over.md`, path: `docs/cut-over.md`, type: `file` }] }] }, `c-1`);
        expect(linkTo(renderNamed("`blood-port/cut-over.md`", { name: `blood-port/cut-over.md`, path: REPORT }), REPORT)).toEqual(expect.any(Object));
    });

    it(`leaves the name alone in running prose and in a message that does not name it`, () => {
        expect(renderNamed(`the cut-over.md above`, { name: `cut-over.md`, path: REPORT })).not.toContain(`md-file-link`);
        expect(renderMarkdown("the `cut-over.md`", `c-1`)).not.toContain(`md-file-link`);
    });

    it(`links a path that spells the folder out without being told`, () => {
        expect(linkTo(renderMarkdown(`In \`/work/${STATE_DIR}/records/artifacts/blood-port/\`.`), `${STATE_DIR}/records/artifacts/blood-port`)).toEqual(expect.any(Object));
    });
});

describe(`a link written the way the container sees files`, () => {
    it(`loses the scheme only the container understands`, () => {
        for (const href of [`file:///work/docs/plan.md`, `sandbox:/work/docs/plan.md`]) {
            expect(linkTo(renderMarkdown(`[the plan](${href})`), `docs/plan.md`)?.textContent).toBe(`the plan`);
        }
    });

    it(`reads an escaped name back as the file's own`, () => {
        expect(linkTo(renderMarkdown(`[the plan](docs/My%20plan.md)`), `docs/My plan.md`)).toEqual(expect.any(Object));
    });

    it(`is no link when it points outside the workspace, and stays one when it is a page of the app`, () => {
        const anchorOf = (html: string): HTMLAnchorElement | null => {
            const holder = document.createElement(`div`);
            holder.innerHTML = html;
            return holder.querySelector(`a`);
        };
        expect(anchorOf(renderMarkdown(`[the log](/tmp/out.log)`))?.hasAttribute(`href`)).toBe(false);
        const settings = insidePath(BOX, page.sandboxSettings());
        expect(anchorOf(renderMarkdown(`[settings](${settings})`))?.getAttribute(`href`)).toBe(settings);
    });
});
