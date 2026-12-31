import type { HostQuery } from "@intentic/extension-api";
import { toValue, unref } from "vue";
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import type { ProcedureName } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { fetchBrowsers, browsersKey } from "../../../features/browsers/browsersQuery";
import { fetchModules, modulesKey } from "../../../features/workspace/health/useModules";
import { S2S_CONTACTS } from "../../../lib/queryKeys";
import type { PageLink, PageName } from "../../../lib/routes/links";
import { capabilitiesKey, fetchCapabilities } from "../../../models/capabilities/useCapabilities";
import { homeQuery } from "../../../models/home/homeChat";
import { useMessagesApi } from "../../../models/contacts/messagesApi";
import { type PeerDoor, HOST_DOOR, WEBEXT_DOOR } from "../../../models/sandbox/devices/usePeerConnect";
import { fetchWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { workspaceTreeKey } from "../../../models/workspace/tree/workspaceTreeKey";
import { registeredViews } from "../../../workbench/views/registry";
import type { WarmTask } from "../warmPlan";
import { warmQuery, type WarmSpec } from "../warmQuery";

// WHAT EACH SECTION OF THE RAIL READS AS IT OPENS, by the page its door leads to: read once at idle (railWarm.ts,
// extensionsWarm.ts), and again on the way to a press where that was not enough (doorWarmth.ts). A section drawn by a
// view (an extension's, or the core's own drawn the same way) says its reads itself, `ViewRegistration.warm`.
//
// Several are kept by a badge the shell draws anyway; they are named all the same, so a page's list is whole and does
// not depend on which badges happen to be on screen. What the rail lab reports as asked on a press
// (_tools/perf, `perf:mobile --rail`) and is not a poll is what is missing here.

// Held for a working day rather than vue-query's five minutes. Nothing on screen reads these until their section is
// opened, so each was collected long before most sections were, and the loader leaves a collected one alone
// (backgroundLoader.ts `wanted`): five minutes on the board and every section was cold again. A push still marks one that
// changed, and the loader reads it back. Two dozen short answers a sandbox, not the diffs and transcripts beside them.
const SECTION_KEPT_MS = 12 * 60 * 60_000;

// A wish is named by the query it fills, so what two sections both read is one wish, and another sandbox's is another. Each
// part of a key is read first: the last is the open sandbox's id AS A REF, which every key ends with, and a ref somebody
// watches cannot be written out as JSON. Written as it stood, naming an extension's wish threw, and until 2026-12-26 not one
// read that a view asked to have ready was ever made ahead of it.
const named = (queryKey: readonly unknown[]): string => `section:${JSON.stringify(queryKey.map((part) => unref(part)))}`;

const read = (query: WarmSpec): WarmTask => warmQuery(named(toValue(query.queryKey)), `rail`, { gcTime: SECTION_KEPT_MS, ...query });

// The same for a procedure an older daemon may not serve, which a daemon that says so is never asked for.
const served = (procedure: ProcedureName, query: WarmSpec): readonly WarmTask[] => (supportsRoute(procedure) ? [read(query)] : []);

const roster = (door: PeerDoor<{ readonly id: string; readonly online: boolean }>): WarmTask =>
    read({ queryKey: door.family.of(), queryFn: async () => [...(await door.read())] });

const capabilities = (): WarmTask => read({ queryKey: capabilitiesKey, queryFn: fetchCapabilities });

const connections = (): readonly WarmTask[] => [
    capabilities(),
    ...served(`extensions.list`, rpcQuery(`extensions.list`)),
    ...served(`system.devices`, rpcQuery(`system.devices`)),
    ...served(`vpn.list`, rpcQuery(`vpn.list`)),
    ...served(`netdisk.list`, rpcQuery(`netdisk.list`)),
    roster(HOST_DOOR),
    roster(WEBEXT_DOOR),
];

const PAGE_READS: Partial<Record<PageName, () => readonly WarmTask[]>> = {
    assistant: () => served(`agents.home`, homeQuery()),
    workspace: () => [
        // The tree comes first: the rail's other permanent surface, and what the whole view is built from.
        read({ queryKey: workspaceTreeKey(), queryFn: fetchWorkspaceTree }),
        // Layout the Changes panel groups rows by; the agent review needs no entry, its layout rides its own diff.
        read({ queryKey: modulesKey(), queryFn: fetchModules }),
        ...served(`panels.list`, rpcQuery(`panels.list`)),
        capabilities(),
        ...served(`roles.list`, rpcQuery(`roles.list`)),
        ...served(`git.repos`, rpcQuery(`git.repos`)),
        ...served(`settings.repoChecks`, rpcQuery(`settings.repoChecks`)),
    ],
    // The threads and the tasks are the tile's own badge's; the contacts it reads only once there is a thread.
    contacts: () => [read({ queryKey: S2S_CONTACTS.of(), queryFn: async () => (await useMessagesApi().contacts()).contacts })],
    browsers: () => [
        read({ queryKey: browsersKey, queryFn: fetchBrowsers }),
        ...served(`bookmarks.list`, rpcQuery(`bookmarks.list`, { profile: OWN_BROWSING_PROFILE })),
    ],
    capabilities: connections,
    devices: connections,
    sandboxSettings: () => [
        ...served(`panels.list`, rpcQuery(`panels.list`)),
        capabilities(),
        ...served(`extensions.list`, rpcQuery(`extensions.list`)),
        ...served(`secrets.wants`, rpcQuery(`secrets.wants`, undefined, { background: true })),
    ],
};

// One view's wishes, contained: one broken warm() costs its own section, not every other's.
const viewReads = (owner: string, id: string, warm: (() => readonly HostQuery[]) | undefined): readonly WarmTask[] => {
    if (warm === undefined) {
        return [];
    }
    try {
        return warm().map(read);
    } catch (error) {
        console.error(`extension ${owner}/${id}: warm() failed`, error);
        return [];
    }
};

/** The reads of the pages the rail always leads to, in the order it draws them. */
export const railPageReads = (): readonly WarmTask[] =>
    ([`assistant`, `workspace`, `contacts`, `capabilities`, `browsers`, `sandboxSettings`] as const).flatMap((name) => PAGE_READS[name]?.() ?? []);

/** The reads of every registered view, whichever tile stands for it. */
export const everyViewReads = (): readonly WarmTask[] =>
    registeredViews().flatMap(({ owner, registration }) => viewReads(owner, registration.id, registration.warm));

/** What one address reads as it opens. */
export const readsBehind = ({ page, params }: Pick<PageLink, `page` | `params`>): readonly WarmTask[] =>
    page === `extension`
        ? registeredViews()
              .filter(({ registration }) => registration.id === params[`ext`])
              .flatMap(({ owner, registration }) => viewReads(owner, registration.id, registration.warm))
        : (PAGE_READS[page]?.() ?? []);
