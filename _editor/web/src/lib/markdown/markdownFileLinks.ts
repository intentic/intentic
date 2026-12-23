import { agentScope, branchScope, scopeFields, type ViewScope } from "../../app/workspaceScope";
import type { NamedArtifact } from "@intentic/sandbox-contract/text/files/row-artifacts";
import { artifactPathOf } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { FILE_REF, fileOfHref, isExternalHref, mentionKey, namesFile, parseRef } from "@intentic/sandbox-contract/text/files/file-mentions";
import { resolveInTree, toWorkspacePath } from "../files/fileRefs";
import { here, linkOf, page } from "../routes/links";
import { namedPicture } from "./namedPictures";

// File mentions in rendered markdown become clickable: a path is matched against the workspace tree and shown by
// filename. Runs on the sanitized DOM, not the source or an HTML string, via a text-node walk, since a regex cannot
// distinguish text from markup; the click lives in openFileRef.
//
// A message may carry the artifacts its words name, each found as its turn ended (TranscriptRow.artifacts). Such a name
// links to that file whatever it looks like: a bare name, a folder, a path from the artifacts folder. Everything else is
// matched here, or resolved on the click.

// Global twin of the shared grammar; a text node is scanned for every match, unlike xterm's single-match need.
const FILE_REF_ALL = new RegExp(FILE_REF.source, `g`);

/** Where the words being linked stand: the document's folder, whose copy they are about, and what they are known to name. */
interface Words {
    readonly dir: string | undefined;
    readonly scope: ViewScope;
    readonly named: ReadonlyMap<string, string>;
}

// A same-origin link to a file of the Workspace written out in full (in either frame, or in the form addresses had before
// frames) is unwrapped back into its reference; any other host or page is left alone, since guessing more broadly would
// hijack links this app has no business intercepting.
const ownWorkspaceRef = (href: string): string | undefined => {
    const url = URL.parse(href, window.location.href);
    if (url === null || url.origin !== window.location.origin) {
        return undefined;
    }
    // The page's own splat is percent-encoded per segment (workspaceHref) and read back decoded; a line can ride as `#L12`.
    const link = linkOf(url.pathname);
    const path = link?.page === `workspace` ? link.params[`path`] : undefined;
    return path === undefined || path === `` ? undefined : `${path}${url.hash}`;
};

// The Workspace's address for a file, in the frame and the sandbox the reader is in, a real URL so middle-click,
// copy-link and the status bar work. `?agent=` rides along for an isolated conversation, `?repo=&branch=` for a branch,
// since a bare path can't tell either tree from the shared one.
const workspaceHref = (path: string, scope: ViewScope): string =>
    here(page.workspace(path, { query: scopeFields(scope) }));

/** The copy a marked link names (markFileLink's data attributes); none is the shared tree. */
export const linkScope = (data: DOMStringMap): ViewScope => {
    const { agent, repo, branch } = data;
    if (agent !== undefined && agent !== ``) {
        return agentScope(agent);
    }
    return branch === undefined || branch === `` || repo === undefined ? agentScope(undefined) : branchScope({ repo, branch });
};

// allow(md-links): `docs/a.md` and `docs/b.md` are an example of the rule, not pages in this repository
// Resolves a relative reference against the document's directory, markdown's own rule (`docs/a.md` linking `./b.md`
// means `docs/b.md`). `dir` is empty at root, undefined for agent/tool output (workspace-root-relative). A `..` past
// the top stays at the top. Shared with the document's pictures (markdownImages.ts).
export const resolveIn = (dir: string | undefined, path: string): string => {
    if (dir === undefined || dir === ``) {
        return path;
    }
    const segments = dir.split(`/`).filter((segment) => segment !== ``);
    for (const segment of path.split(`/`)) {
        if (segment === `` || segment === `.`) {
            continue;
        }
        if (segment === `..`) {
            segments.pop();
            continue;
        }
        segments.push(segment);
    }
    return segments.join(`/`);
};

// The workspace-relative file a reference names, or undefined outside the workspace; matched against the tree since
// a model's path is often only the tail. Matched in the copy the words are about (`agent`), never the one on screen: a
// conversation's new file is in its checkout alone, and another copy's same-named file is a different file. An
// unmatched reference keeps its literal form, resolved daemon-side on click.
const linkTarget = (rawPath: string, { dir, scope, named: known }: Words): string | undefined => {
    const target = known.get(mentionKey(rawPath)) ?? toWorkspacePath(rawPath, scope);
    if (target === undefined || rawPath.startsWith(`/`) || known.has(mentionKey(rawPath)) || artifactPathOf(rawPath) !== undefined) {
        return target;
    }
    const named = resolveIn(dir, target);
    return resolveInTree(named, scope) ?? named;
};

// What a scanned reference reads as once linked: `name.ext:line`, since the path identifies by tail, not full text.
// Never applied to a link markdown itself authored, whose text is the author's own words.
// A folder keeps its closing slash.
const linkLabel = (rawPath: string, line: number | undefined): string => {
    const name = rawPath.slice(rawPath.lastIndexOf(`/`, rawPath.length - 2) + 1);
    return line === undefined ? name : `${name}:${line}`;
};

// Turn an anchor into a workspace file link. The line rides in a data attribute, read by an in-page click, since a
// new tab would otherwise land on line 1; the agent scope rides in the href, so a new tab still opens the right tree.
const markFileLink = (anchor: HTMLAnchorElement, path: string, line: number | undefined, scope: ViewScope): void => {
    anchor.classList.add(`md-file-link`);
    anchor.setAttribute(`href`, workspaceHref(path, scope));
    anchor.dataset[`file`] = path;
    if (line !== undefined) {
        anchor.dataset[`line`] = String(line);
    }
    if (scope.agent !== undefined) {
        anchor.dataset[`agent`] = scope.agent;
    }
    if (scope.branch !== undefined) {
        anchor.dataset[`repo`] = scope.repo;
        anchor.dataset[`branch`] = scope.branch;
    }
    // The link text can be prose (`[the config](src/foo.ts)`), so name the destination on hover.
    anchor.title = line === undefined ? path : `${path}:${line}`;
};

// Whether a root-relative address is one of the app's own pages, which a link in prose may well point at.
const ownPage = (href: string): boolean => {
    const url = URL.parse(href, window.location.href);
    return url !== null && linkOf(url.pathname) !== undefined;
};

// An anchor markdown itself produced. A relative target resolves as a file reference (`[label](path#L42)`); an
// outbound one opens its own tab instead, since navigating in place would tear down the chat's running view. One to a
// path of the container outside the workspace leads nowhere from here, so it stops being a link.
const linkifyAnchor = (anchor: HTMLAnchorElement, words: Words): void => {
    const href = anchor.getAttribute(`href`);
    if (href === null || href === `` || href.startsWith(`#`)) {
        return;
    }
    // Checked before the external test, since a self-referencing full URL would otherwise be treated as external.
    const external = isExternalHref(href);
    const written = external ? ownWorkspaceRef(href) : fileOfHref(href);
    if (written === undefined) {
        if (external) {
            anchor.setAttribute(`target`, `_blank`);
            anchor.setAttribute(`rel`, `noopener noreferrer`);
        }
        return;
    }
    const { path, line } = parseRef(written);
    const target = linkTarget(path, words);
    if (target !== undefined) {
        markFileLink(anchor, target, line, words.scope);
    } else if (!ownPage(href)) {
        anchor.removeAttribute(`href`);
    }
};

// What a whole run of inline code names: an artifact the message is known to name or that it spells out, or the picture
// this conversation's tools showed under that bare name (namedPictures.ts), which is all there is to go by while the turn
// still runs. Only whole inline code: in running prose a name is too often the word, not the file.
const codeTarget = (code: string, { named, scope }: Words): string | undefined => {
    if (!namesFile(code)) {
        return undefined;
    }
    const key = mentionKey(code);
    return named.get(key) ?? artifactPathOf(key) ?? (key.includes(`/`) ? undefined : namedPicture(scope.agent, key));
};

const linkifyCode = (node: Text, words: Words): boolean => {
    const code = node.data.trim();
    const target = node.parentElement?.tagName === `CODE` && node.parentElement.textContent?.trim() === code ? codeTarget(code, words) : undefined;
    if (target === undefined) {
        return false;
    }
    const { path, line } = parseRef(code);
    const anchor = document.createElement(`a`);
    anchor.textContent = linkLabel(path, line);
    markFileLink(anchor, target, line, words.scope);
    node.replaceWith(anchor);
    return true;
};

// Splits one text node around every file reference in it; left untouched as the original node when nothing maps
// into the workspace.
const linkifyText = (node: Text, words: Words): void => {
    if (linkifyCode(node, words)) {
        return;
    }
    const text = node.data;
    FILE_REF_ALL.lastIndex = 0;
    const parts = document.createDocumentFragment();
    // How much of `text` has been moved into `parts`; still 0 at the end means nothing matched.
    let taken = 0;
    for (let match = FILE_REF_ALL.exec(text); match !== null; match = FILE_REF_ALL.exec(text)) {
        const { path, line } = parseRef(match[0]);
        const target = linkTarget(path, words);
        if (target === undefined) {
            // A path outside the workspace stays plain text.
            continue;
        }
        parts.append(text.slice(taken, match.index));
        const anchor = document.createElement(`a`);
        anchor.textContent = linkLabel(path, line);
        markFileLink(anchor, target, line, words.scope);
        parts.append(anchor);
        taken = match.index + match[0].length;
    }
    if (taken === 0) {
        return;
    }
    parts.append(text.slice(taken));
    node.replaceWith(parts);
};

/** What a message is known to name, by the key a mention is looked up under (mentionKey). */
export const artifactsByName = (artifacts: readonly NamedArtifact[] | undefined): ReadonlyMap<string, string> =>
    new Map((artifacts ?? []).map(({ name, path }) => [name, path]));

// Linkify every reference in a sanitized fragment, in place; `dir` resolves relative refs, `scope` names the
// workspace copy, `named` what the words are known to name. Skips <a> (already targeted) and <pre> (still the code placeholder); inline <code> is scanned.
export const linkifyFileRefs = (
    fragment: DocumentFragment,
    dir: string | undefined,
    scope: ViewScope,
    named: ReadonlyMap<string, string> = new Map(),
): void => {
    const words: Words = { dir, scope, named };
    fragment.querySelectorAll(`a`).forEach((anchor) => linkifyAnchor(anchor, words));
    // Collected before any rewriting: replacing a node mid-walk invalidates the walker's position.
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        // A text node sitting directly in the fragment (a bare top-level string) has no parent element at all.
        const parent = (node as Text).parentElement;
        if (parent === null || parent.closest(`a, pre`) === null) {
            texts.push(node as Text);
        }
    }
    texts.forEach((text) => linkifyText(text, words));
};
