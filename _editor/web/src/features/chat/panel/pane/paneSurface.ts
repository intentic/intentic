import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { Router } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { here, page } from "../../../../lib/routes/links";
import { useAgents } from "../../../../models/fleet/useAgents";
import { agentSeed } from "../../../../models/fleet/useAgents-actions";
import { summonChat } from "../../../../models/conversations/run/summon";
import { agentTabOf } from "../../../../models/conversations/panel/useChat-reveal";
import { snapshotTab } from "../../../../models/conversations/tabs/tabSnapshot";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { fileLinkDecorator } from "../../../../lib/markdown/renderMarkdown";
import { navigateInApp } from "../../../../workbench/window/mainWindow";
import { openWorkTerminal } from "../../../../models/terminal/useWorkTerminals";
import { terminalTabFor } from "../../../../models/terminal/runnerTerminals";
import { runnerOf } from "../../../../models/placement/runnerPlacement";
import { openWorkspaceRef } from "../../../../models/workspace/files/openFileRef";
import { picture } from "../../../../models/workspace/home/thumbnails";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { agentToolChildren } from "../../../../models/conversations/transcript/agentTranscript";
import type { useShotViewer } from "../../transcript/shots/useShotViewer";
import { linkedConversationHref, openLinkedSubagent } from "../../../../models/fleet/linkedSubagent";
import { draftInOrigin } from "../../../../models/fleet/freshSession";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { agentScope } from "../../../../app/workspaceScope";

// What a pane's tool cards can lead to: the chat's own checkout, terminal and browser, the calls a delegation's card
// holds in the chat's record, navigating in the app's own window, and the roster's word on the subagents its calls
// started. A path resolves in the conversation's own copy of the workspace (workspaceScope), the shared tree for none;
// read through getters, since a pane's conversation can change under it.
export const paneSurface = (conversation: () => Conversation, router: Router, subagents: () => readonly SubagentSession[]): ChatSurface => {
    const agent = (): string | undefined => conversation().scope.value;
    const navigate = (route: string): void => navigateInApp(router, route);
    return {
        resultConversation: () => conversation().conversationId,
        resultBox: () => conversation().box.value,
        // A guest is fenced out of Files (guestPaths.ts), so its documents open where it reads them.
        resultsInPlace: () => useTier().isGuest.value,
        // The daemon's re-encoded view rather than the file, in the conversation's own scope like `openFile`.
        imageUrl: (path) => picture(agentScope(agent()), path, `view`)?.url,
        openFile: (path, line) => openWorkspaceRef(path, line, agentScope(agent())),
        files: () => agentScope(agent()),
        // After what the reader already wrote, never over it.
        draftMessage: (text) => {
            const draft = conversation().draft.value.trim();
            conversation().draft.value = draft === `` ? text : `${draft}\n\n${text}`;
            focusComposer();
        },
        // A fresh session's findings go back to the conversation whose work it read, while that one is on the fleet.
        fixIn: () => {
            const agents = useAgents();
            const of = agents.agentById(conversation().conversationId)?.fresh?.of;
            const origin = of === undefined ? undefined : agents.agentById(of);
            return origin === undefined || origin.archivedAt !== undefined
                ? undefined
                : { title: agentDisplayTitle(origin), draft: (text) => draftInOrigin(origin, text) };
        },
        // Same file-link decoration as the assistant's own prose, rebuilt per fragment since `agent` can change under it.
        decorate: (fragment) => fileLinkDecorator({ agent: agent() })(fragment),
        commandTerminal: () => conversation().agentTerminal.value,
        // A session of a conversation that runs on a runner (a job's, its agent's) is the runner's: opened as its tab.
        watchTerminal: (session) => openWorkTerminal(terminalTabFor(conversation().conversationId, session, runnerOf)),
        commandBrowser: () => conversation().agentBrowser.value,
        watchBrowser: (session) => navigate(here(page.browsers(session))),
        toolChildren: (toolId) => {
            const chat = conversation();
            return agentToolChildren(chat.conversationId, toolId, chat.box.value);
        },
        conversationRoute: (id) => here(page.agent(id)),
        subagent: (id) => subagents().find((session) => session.id === id),
        linkedRoute: (id) => {
            const session = subagents().find((candidate) => candidate.id === id);
            const href = session === undefined ? undefined : linkedConversationHref(session);
            return href === undefined ? undefined : { href, sandbox: session?.linked?.sandbox ?? `` };
        },
        navigate,
        // A spawned child opens as a look, as its row in the tray does; an in-process one steps this chat's column into it.
        openSubagent: ({ id, kind }) => {
            // A task handed to a linked sandbox has no transcript here: it opens where it runs, in a window of its own.
            if (kind === `linked`) {
                const session = subagents().find((candidate) => candidate.id === id);
                if (session !== undefined) {
                    openLinkedSubagent(session);
                }
                return;
            }
            const agents = useAgents();
            if (kind === `spawned`) {
                const child = agents.agentById(id);
                if (child === undefined) {
                    navigate(here(page.agent(id)));
                    return;
                }
                agents.show(child, `peek`);
                return;
            }
            const chat = conversation();
            const card = agents.agentById(chat.conversationId);
            summonChat({ kind: `subagent`, parent: card === undefined ? snapshotTab(chat) : agentTabOf(agentSeed(card)), id });
        },
    };
};

// The same surface under the turns, whose pictures open in the pane's viewer, or as the file where no strip holds one.
export const viewingIn = (surface: ChatSurface, viewer: Pick<ReturnType<typeof useShotViewer>, "viewCall">): ChatSurface => ({
    ...surface,
    viewPicture: (toolId, path) => {
        if (!viewer.viewCall(toolId, path)) {
            surface.openFile?.(path);
        }
    },
});
