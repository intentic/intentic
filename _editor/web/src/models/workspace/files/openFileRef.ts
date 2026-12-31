import { STATE_DIR } from "@intentic/constants";
import type { WorkspaceResolve } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { useDevice } from "@intentic/ui";
import { navigation } from "../../../workbench/navigation/navigation";
import { sectionReachable } from "../../../workbench/views/registry";
import { FILE_SIDE_VIEW, type FileArrival, fileSideInput, folderSideInput, missingFileSideInput, noteArrival } from "../../../workbench/side/sideFileInput";
import { type SideInput, sideDocked } from "../../../workbench/side/sideTabs";
import { lookBeside } from "../../../workbench/side/sideViews";
import { handOffToMainWindow } from "../../../workbench/window/mainWindow";
import { lookUpWorkspaceRef } from "./resolveFileRef";
import { useWorkspaceTabs } from "../tabs/useWorkspaceTabs";
import { setProjectScope, withinScope } from "../../../app/projectScope";
import { SHARED_SCOPE, scopeFields, type ViewScope, workspaceScope, workspaceView } from "../../../app/workspaceScope";
import { linkScope } from "../../../lib/markdown/markdownFileLinks";
import { here, isPage, page } from "../../../lib/routes/links";

// `.intentic` is bind-mounted into every isolated namespace, so a path under it is shared regardless of scope.
export const sharedStatePath = (path: string): boolean => path.startsWith(`${STATE_DIR}/`);

// The one navigation every clickable file reference (terminal link, prose mention, tool card chip) funnels
// through. Split from fileRefs, which only defines what a reference looks like, so the markdown renderer avoids
// pulling in the router or tab singleton.

// Whether this window has a side panel to look at a file in, for a reader the Workspace is open to.
const canLookBeside = (): boolean => sideDocked.value && sectionReachable(here(page.workspace()));
// Whether a reference is looked at beside rather than opened: anywhere but the Workspace itself.
const peeksBeside = (): boolean => canLookBeside() && !isPage(navigation().currentRoute.value, `workspace`);

// What is worth saying beside the file a reference opened: that nothing matched (and what it may have meant), that it is
// one of several, or that the conversation renamed it since. undefined when there is nothing to say, or no answer.
const arrivalFrom = (asked: string, found: WorkspaceResolve | undefined): FileArrival | undefined => {
    if (found === undefined) {
        return undefined;
    }
    const arrival: FileArrival = { asked };
    if (found.path === undefined) {
        if (found.nearby !== undefined) {
            arrival.nearby = found.nearby;
        }
        return arrival;
    }
    if (found.others !== undefined) {
        arrival.matches = [found.path, ...found.others];
    }
    if (found.renamedFrom !== undefined) {
        arrival.renamedFrom = found.renamedFrom;
    }
    return arrival.matches === undefined && arrival.renamedFrom === undefined ? undefined : arrival;
};

const sideInputFor = (asked: string, found: WorkspaceResolve | undefined, agent: string | undefined): SideInput => {
    if (found !== undefined && found.path === undefined) {
        return missingFileSideInput(asked, agent);
    }
    const path = found?.path ?? asked;
    // A bare name written in a conversation can turn out to be an artifact, which every copy shares.
    const copy = sharedStatePath(path) ? undefined : agent;
    return found?.folder === true ? folderSideInput(path, copy) : fileSideInput(path, copy);
};

// Opens what a reference turned out to mean beside the section: the file, noting how it was reached when that is worth
// saying, a folder listed, or, when nothing matched, a tab that says so and offers what it may have meant. `found`
// undefined is a daemon nobody could ask: the reference opens as written and the file says what it finds.
// A peek beside names a conversation's copy or the shared tree; a branch the Workspace shows is looked at in the Workspace.
const openFoundBeside = (asked: string, found: WorkspaceResolve | undefined, agent: string | undefined, line?: number): void => {
    const input = sideInputFor(asked, found, agent);
    noteArrival(input, arrivalFrom(asked, found));
    lookBeside(FILE_SIDE_VIEW, input, line === undefined ? {} : { line });
};

// Resolves the reference before opening it, since a path written in prose is often a suffix of the real one.
// Where it opens is the file's home or beside it: standing in the Workspace, the file opens there; anywhere else it is
// peeked in the side panel and the section the rail put in the main area stays put. A popped-out chat has a side panel of
// its own, so a file mentioned there is looked at there. A window with no side panel (a phone, a popped-out terminal),
// and a reader the Workspace is closed to, keep the Workspace route.
export const openWorkspaceRef = async (path: string, line?: number, asked?: ViewScope): Promise<void> => {
    // Set before the hand-off below, so both windows resolve the same file.
    const scope = sharedStatePath(path) ? SHARED_SCOPE : asked;
    if (peeksBeside() && (scope ?? workspaceScope()).branch === undefined) {
        // Resolved in the copy it names, which the Workspace's own scope is left alone by: a look is not a move.
        const copy = scope ?? workspaceScope();
        openFoundBeside(path, await lookUpWorkspaceRef(path, copy), copy.agent, line);
        return;
    }
    // Any other popped-out panel has no app to route to; hand off unresolved so the app's own window resolves it, and
    // decides there whether it opens beside.
    if (handOffToMainWindow({ kind: `file`, path, line, scope })) {
        return;
    }
    await openInWorkspace(path, line, scope);
};

// A folder's address in the Workspace: its own path on a desktop (folderRoute.ts opens the home on it), the drill-down's
// `?dir=` on a phone, where every path is a file.
const folderPage = (dir: string) => {
    const scope = scopeFields(workspaceView.value);
    return useDevice().mobile.value ? page.workspace(undefined, { query: { ...scope, dir } }) : page.workspace(dir, { query: scope });
};

// The Workspace route itself, with the file open in its editor: what a reference did before the side panel, and what a
// peek's "Open in Workspace" still does. Switches the Workspace to the copy the reference named. A reference nothing
// matched opens no editor tab, which would only close again as the read came back empty: with a side panel in the
// window it is said there, as anywhere else, and the Workspace is left as it was.
export const openInWorkspace = async (path: string, line?: number, scope?: ViewScope): Promise<void> => {
    // A floating panel has no Workspace to route to; hand off unresolved so the app's own window resolves it.
    if (handOffToMainWindow({ kind: `file`, path, line, scope, home: true })) {
        return;
    }
    const copy = scope ?? workspaceScope();
    const found = await lookUpWorkspaceRef(path, copy);
    if (found !== undefined && found.path === undefined && canLookBeside() && copy.branch === undefined) {
        openFoundBeside(path, found, copy.agent, line);
        return;
    }
    const target = found?.path ?? path;
    // `SHARED_SCOPE` means the shared tree, not "leave as is". What every copy shares is shown there, however it was named.
    if (scope !== undefined) {
        workspaceView.value = sharedStatePath(target) ? SHARED_SCOPE : scope;
    }
    // A reference outside the open project (another project's file, or the state dir, which is outside every project)
    // names a file no scoped tree or home can show. Widening to the whole workspace is the same move the agent scope
    // above makes: what is being opened is what has to be on screen, so the folder it lives in has to be reachable.
    if (!withinScope(target)) {
        setProjectScope(undefined);
    }
    if (found?.folder === true) {
        await navigation().push(here(folderPage(target)));
        return;
    }
    const { openFile, openAtLine } = useWorkspaceTabs();
    if (line !== undefined) {
        openAtLine(target, line);
    } else {
        openFile(target);
    }
    // No-op when already on the route; the scope rides the query so the route and singleton stay in sync.
    await navigation().push(here(page.workspace(target, { query: scopeFields(workspaceView.value) })));
};

// Delegated click handler for file links rendered inside v-html (anchors host no per-link listener). A modified
// click is left to the browser; a plain left click is intercepted to avoid an SPA reload and carry the line number.
export const openFileRefFromEvent = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
    }
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(`a.md-file-link`);
    const path = link?.dataset[`file`];
    if (link === null || link === undefined || path === undefined || path === ``) {
        return;
    }
    event.preventDefault();
    const line = Number(link.dataset[`line`]);
    // A shared conversation's link carries no `data-agent`; that absence means the shared tree, not "unset".
    void openWorkspaceRef(path, Number.isInteger(line) && line > 0 ? line : undefined, linkScope(link.dataset));
};
