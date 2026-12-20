import { isRecord } from "@intentic/base/escape";
import { parseJsonOr } from "@intentic/base/json";
import type { CapabilityFacts, Disposable, ExtensionContext, IntenticApi, PickedModel, ProcessStatus, RepoFacts } from "@intentic/extension-api";
import { extensionApiVersion, flattenQuery, mergeQuery } from "@intentic/extension-api";
import { extensionIdOf, sandboxRouteAllowed } from "@intentic/extension-manifest";
import { useDevice, useTheme } from "@intentic/ui";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { HOST_NATIVE_ENVIRONMENT, hostConnectionKey, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { watch } from "vue";
import { projectScope, setProjectScope, withinScope } from "../app/projectScope";
import { useAudience } from "../app/useAudience";
import { effortLabelOf, effortRungOf } from "../models/providers/effortScale";
import { modelLabelFor } from "../models/providers/providerCatalog";
import { agentRunChoice, runAllowance, shellModelPicking } from "../models/conversations/accounts/shellModelPicking";
import { askShareLink } from "../models/share-links/shareLinkAsk";
import { summonChat } from "../models/conversations/run/summon";
import { useChat } from "../models/conversations/run/useChat";
import { accountsOf } from "../models/conversations/accounts/useChat-accounts";
import { useAgents } from "../models/fleet/useAgents";
import { startAgent } from "../models/fleet/agentActions";
import { draftFromBranch } from "../models/fleet/branches/branchStart";
import { hostLaunchAgent } from "./agentLaunch";
import { modelRungs } from "./modelRungs";
import { extensionBackendApi } from "./backendApi";
import { extensionSettingsApi } from "./settingsApi";
import { extensionSessionApi } from "./sessionApi";
import { declaredChord } from "../workbench/commands/builtinCommands";
import { registerCommand, executeCommand } from "../workbench/commands/useCommands";
import { queryClient } from "../lib/queryPersistence";
import { sandboxJson, sandboxRequest } from "../client/sandbox/sandboxClient";
import { sandboxRaw } from "../client/sandbox/sandboxRaw";
import { gatedSandboxRpc, sandboxRpc } from "../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../client/sandbox/useSandboxQuery";
import { useTerminalPanel } from "../models/terminal/useTerminalPanel";
import { remoteApiOf } from "../models/sandbox/devices/remote/remoteApi";
import { useSandboxScope } from "../client/sandbox/scope/useSandboxScope";
import { openDeviceTerminal } from "../features/sandbox/devices/remote/remoteActions";
import { sandboxKey } from "../app/storage/activeSandbox";
import { rpcKey } from "../lib/queryKeys";
import { useSandbox } from "../client/sandbox/useSandbox";
import { useWorkspaceTabs } from "../models/workspace/tabs/useWorkspaceTabs";
import { diffTabId } from "../models/workspace/tabs/workspaceTabs";
import { documentProvider, registerDocumentProvider } from "../workbench/views/documentRegistry";
import { extensionSideViewId, registerExtensionSideView } from "../core-views/extensionSideViews";
import { SideInputSchema } from "../workbench/side/sideTabs";
import { revealSideView, sideViewOf } from "../workbench/side/sideViews";
import { onFilesChanged } from "../workbench/workspace-events/fileEvents";
import { onRefsChanged, onReposChanged } from "../workbench/workspace-events/repoEvents";
import { registerView } from "../workbench/views/registry";
import { registerViewer } from "../workbench/views/viewerRegistry";
import { previewAddress } from "../features/preview/previewAddress";
import { pageSourcesApi } from "./pageSources";
import { navigation } from "../workbench/navigation/navigation";
import { here, page } from "../lib/routes/links";
import { addressOf, linksApi } from "./apiLinks";
import { registerFileBindings } from "../workbench/workspace-events/fileBindings";
import { recordSandboxCall } from "./sandboxUsage";
import { uuid } from "../lib/uuid";

// The host's implementation of IntenticApi, one instance per activated extension. Every registration is gated on the
// approved manifest's declarations; all are tracked on context.subscriptions so deactivation can unwind them.

// `api.sandbox.query`: the wrapper the shell reads through, run as it is rather than copied, so an extension's read is
// gated on the sandbox answering, timed with the shell's reads and its failure said in words by the same code. Checked
// by the same rule as `fetch`: the manifest is consulted by whatever `queryFn` calls.
const hostQuery: IntenticApi[`sandbox`][`query`] = (spec, aimedAt) => useSandboxQuery({ ...spec }, aimedAt);

// The live workspace facts, bound by useExtensionHost from the panels/capabilities composables as accessor functions.
export interface HostBindings {
    readonly repos: () => readonly RepoFacts[];
    readonly capabilities: () => readonly CapabilityFacts[];
}

/* WHAT TO CALL A SELECTION, the one place a (provider, model, account, effort) selection is turned into words for an extension. */
// The account half of that, lifted out so the builder below stays one flat literal: which id was pinned, and what the owner would recognise it as.
const namedAccount = (provider: AgentProvider, account: string | undefined): Pick<PickedModel, "account" | "accountLabel"> => {
    const connected = account === undefined ? undefined : accountsOf(provider).find((entry) => entry.id === account);
    return {
        ...(account !== undefined ? { account } : {}),
        ...(connected !== undefined ? { accountLabel: connected.email ?? connected.label } : {}),
    };
};

const named = (selection: {
    readonly provider: AgentProvider;
    readonly model: string;
    readonly account?: string | undefined;
    readonly harness?: AgentHarness | undefined;
    readonly effort?: string | undefined;
    readonly thinking?: boolean | undefined;
    readonly fast?: boolean | undefined;
}): PickedModel => {
    const { provider, model, account, harness, effort, thinking, fast } = selection;
    const effortLabel = effortLabelOf(effort, provider, model, thinking, harness);
    const ladder = effortRungOf(effort, provider, model, thinking, harness);
    return {
        provider,
        model,
        // The one naming rule for a (provider, model) pair, shared with the composer pill and the shell's run buttons.
        label: modelLabelFor(provider, model),
        ...namedAccount(provider, account),
        ...(harness !== undefined ? { harness } : {}),
        ...(effort === undefined || effort === `` ? {} : { effort }),
        ...(effortLabel === undefined ? {} : { effortLabel }),
        // Read together or not at all: a rung means nothing without the ladder it is counted on.
        effortRung: ladder?.rung,
        effortRungs: ladder?.rungs,
        ...(thinking !== undefined ? { thinking } : {}),
        ...(fast !== undefined ? { fast } : {}),
    };
};

// Live activation per extension id; a second createExtensionApi for the same id retires the prior one.
const activations = new Map<string, readonly Disposable[]>();

// Retires an extension's live activation: disposes everything `track()` collected (views, viewers, commands, bindings,
// watchers). Used to supersede a re-activation and to switch an extension off without a reload.
export const deactivateExtension = (extensionId: string): void => {
    for (const disposable of activations.get(extensionId) ?? []) {
        disposable.dispose();
    }
    activations.delete(extensionId);
};

// Retires every activation for the one event that invalidates them all: the active sandbox changing. Runs before a load
// pass decides what to activate, since until then every tile on screen still belongs to the old sandbox.
export const deactivateAllExtensions = (): void => {
    // Safe to delete from the map while iterating its keys: a Map iterator visits in insertion order and dropping the
    // current entry skips nothing after it.
    for (const extensionId of activations.keys()) {
        deactivateExtension(extensionId);
    }
};

// api.sideViews, gated like documents: a registration only for an id the manifest declares, an open only of this
// extension's own registered side views and only on an input of plain values, since the tab is stored and handed between
// windows. A popped-out window hands the open to the app's own; a phone, with no side panel, goes to the view's home.
const sideViewsApi = (
    extensionId: string,
    contributes: ExtensionSummary["manifest"]["contributes"],
    track: (disposable: Disposable) => Disposable,
): IntenticApi["sideViews"] => {
    const declared = new Map((contributes?.sideViews ?? []).map((view) => [view.id, view]));
    return {
        register: (view) => {
            const entry = declared.get(view.id);
            if (entry === undefined) {
                throw new Error(`side view "${view.id}" is not declared in the manifest's contributes.sideViews`);
            }
            return track(registerExtensionSideView(extensionId, entry, view, (path) => void navigation().push(addressOf(path))));
        },
        open: (id, input, options) => {
            const view = extensionSideViewId(extensionId, id);
            const plain = SideInputSchema.safeParse(input).data;
            if (!declared.has(id) || sideViewOf(view) === undefined || plain === undefined) {
                return;
            }
            const keep = options?.keep === true;
            revealSideView(view, plain, { keep });
        },
    };
};

export const createExtensionApi = (
    summary: ExtensionSummary,
    host: HostBindings,
    fromInventory = true,
): { readonly api: IntenticApi; readonly context: ExtensionContext } => {
    const extensionId = extensionIdOf(summary.manifest);
    const remote = remoteApiOf(useSandboxScope());
    deactivateExtension(extensionId);
    const subscriptions: Disposable[] = [];
    activations.set(extensionId, subscriptions);
    const track = (disposable: Disposable): Disposable => {
        subscriptions.push(disposable);
        return disposable;
    };

    const contributes = summary.manifest.contributes;
    const declaredViews = new Map((contributes?.views ?? []).map((view) => [view.id, view]));
    const declaredViewers = new Map((contributes?.viewers ?? []).map((viewer) => [viewer.id, viewer]));
    const declaredDocuments = new Map((contributes?.documents ?? []).map((document) => [document.id, document]));
    const declaredCommands = new Map((contributes?.commands ?? []).map((command) => [command.command, command]));
    const declaredProcesses = new Set((contributes?.processes ?? []).map((process) => process.name));

    // Declarative, like settings and processes: unwinds along with the extension's other subscriptions.
    if (contributes?.files !== undefined) {
        track(registerFileBindings(extensionId, contributes.files));
    }
    // The prefixes `onDidChangeFiles` scopes listeners to, from the approved manifest, so an extension cannot widen
    // what wakes it.
    const declaredFilePaths = (contributes?.files ?? []).map((file) => file.path);

    const declaredProcess = (name: string): { readonly id: string; readonly name: string } => {
        if (!declaredProcesses.has(name)) {
            throw new Error(`process "${name}" is not declared in the manifest's contributes.processes`);
        }
        return { id: summary.id, name };
    };

    // The manifest's declared sandbox-route allowlist: an undeclared method+path throws, so a bundle can only reach
    // approved daemon routes.
    const sandboxPermissions = summary.manifest.permissions?.sandbox ?? [];
    // The extension's own namespace (`/x/<id>/`) passes ungated, since that is its own code; every other extension's
    // namespace still needs a declaration.
    const ownNamespace = `/x/${summary.id}/`;
    // A path relative to the extension's own backend, onto its namespace: `sessions` and `/sessions` alike. The routing
    // id is the install id (`summary.id`), which for an extension installed by a card is the card's id, not
    // `publisher.name`, so a bundle that spelled the prefix itself addressed a namespace that was not its own.
    const backendPath = (path: string): string => `${ownNamespace}${path.replace(/^\/+/u, ``)}`;
    const guardSandbox = (path: string, init?: RequestInit): void => {
        if (path.startsWith(ownNamespace) || path.split(`?`)[0] === ownNamespace.slice(0, -1)) {
            return;
        }
        const method = init?.method ?? `GET`;
        if (!sandboxRouteAllowed(sandboxPermissions, method, path)) {
            throw new Error(
                `extension "${extensionId}" called undeclared sandbox route ${method.toUpperCase()} ${path}: declare it in permissions.sandbox in the manifest`,
            );
        }
        // The gate just decided which declared entry covers this call; kept as the only evidence anywhere that a
        // permission is earned.
        recordSandboxCall(summary.id, sandboxPermissions, method, path);
    };

    // The same gate for a typed call: turns the named procedure into its method and path, then applies the identical
    // allowlist and usage record. A procedure the contract doesn't declare is refused, since reaching it means a
    // hand-built path bypassed the manifest.
    const rpc = gatedSandboxRpc((procedure, input, contract) => {
        const request = contract.sandboxRequestFor(procedure, input);
        if (request === undefined) {
            throw new Error(
                `extension "${extensionId}" called sandbox procedure ${procedure.join(`.`)}, which this build's contract does not declare`,
            );
        }
        guardSandbox(request.path, { method: request.method });
    });

    const { scheme } = useTheme();
    const { audience } = useAudience();

    const api: IntenticApi = {
        apiVersion: extensionApiVersion,
        views: {
            register: (view) => {
                const declared = declaredViews.get(view.id);
                if (declared === undefined || declared.surface !== view.surface) {
                    throw new Error(`view "${view.id}" (${view.surface}) is not declared in the manifest's contributes.views`);
                }
                // The manifest's label and badge permission win over the runtime value; a view never approved to badge
                // loses only that function, not the registration. `asks` is dropped: nothing draws it since the Needs you
                // inbox left the editor (2026-10-12); a view's asks go to `api.asks` (2.82.0) now.
                const { badge, asks: _undrawn, ...rest } = view;
                const mayBadge = declared.badge === true;
                return track(
                    registerView(extensionId, {
                        ...rest,
                        label: declared.label,
                        badge: mayBadge ? badge : undefined,
                    }),
                );
            },
        },
        viewers: {
            register: (viewer) => {
                const declared = declaredViewers.get(viewer.id);
                if (declared === undefined) {
                    throw new Error(`viewer "${viewer.id}" is not declared in the manifest's contributes.viewers`);
                }
                // File extensions, fetch kind and precedence come from the approved manifest; the extension supplies
                // only the components, and a compare component only counts where the manifest declared one.
                return track(
                    registerViewer({
                        owner: extensionId,
                        id: viewer.id,
                        extensions: declared.extensions,
                        fetch: declared.fetch,
                        edit: declared.edit === true,
                        component: viewer.component,
                        ...(declared.compare === true && declared.fetch === `blob` && viewer.compare !== undefined ? { compare: viewer.compare } : {}),
                    }),
                );
            },
        },
        documents: {
            register: (provider) => {
                const declared = declaredDocuments.get(provider.id);
                if (declared === undefined) {
                    throw new Error(`document provider "${provider.id}" is not declared in the manifest's contributes.documents`);
                }
                // The family label is the manifest's, like a view's; the per-row wording stays with the provider, which
                // is the only thing that knows what it found.
                return track(
                    registerDocumentProvider({
                        owner: extensionId,
                        id: provider.id,
                        label: declared.label,
                        detect: provider.detect,
                        component: provider.view,
                    }),
                );
            },
            // Scoped to this extension's own providers and to a path it has an offer for; the tab carries the title and
            // glyph the tree row would have used, not the caller's guess.
            open: (id, path) => {
                const provider = documentProvider(extensionId, id);
                const offer = provider?.detect(path);
                if (provider === undefined || offer === undefined) {
                    return;
                }
                useWorkspaceTabs().openDocument(extensionId, id, path, offer.title, offer.icon);
            },
        },
        sideViews: sideViewsApi(extensionId, contributes, track),
        // The Inbox of findings (2.81.0) and the Asks page (2.82.0), each taking sources that name a declared view.
        ...pageSourcesApi(extensionId, declaredViews, track),
        commands: {
            register: (command, handler) => {
                const declared = declaredCommands.get(command);
                if (declared === undefined) {
                    throw new Error(`command "${command}" is not declared in the manifest's contributes.commands`);
                }
                // Title/icon/keybinding/when all come from the approved manifest, never the runtime call, so the
                // shortcut is bound only as declared and only in the context named.
                return track(
                    registerCommand({
                        owner: extensionId,
                        command,
                        title: declared.title,
                        category: declared.category,
                        icon: declared.icon,
                        keybinding: declaredChord({ keybinding: declared.keybinding, mac: declared.mac }),
                        when: declared.when,
                        handler,
                    }),
                );
            },
            execute: (command, ...args) => executeCommand(command, ...args),
        },
        settings: extensionSettingsApi(summary, fromInventory, track),
        backend: extensionBackendApi(backendPath, summary, fromInventory),
        sandbox: {
            rpc,
            request: (path, init) => {
                guardSandbox(path, init);
                return sandboxRequest(path, init);
            },
            json: (path, init) => {
                guardSandbox(path, init);
                return sandboxJson(path, init);
            },
            // No guard of its own: whatever `queryFn` reaches for goes through `request`/`json`/`rpc`, which each check
            // the manifest.
            fetch: (query) => queryClient.fetchQuery({ ...query, queryKey: [...query.queryKey] }),
            query: hostQuery,
            reachable: () => useSandbox().reachable.value === true,
            key: (...parts) => sandboxKey(...parts),
            // The shell's own key for the read, so a view and the shell share one entry and the daemon's pushes for the
            // procedure reach it; the SDK's procedure names are the contract's, the same set the shell's are.
            readKey: (procedure, input) => rpcKey(procedure, input),
            origin: () => {
                const base = useSandbox().daemonUrl.value;
                return base === undefined || base === `` ? undefined : base;
            },
            // The same optimistic default useTier makes (`owner` until the platform summary loads); this gates
            // affordances, the daemon gates acts.
            tier: () => useSandbox().active.value?.tier ?? `owner`,
            role: () => useSandbox().active.value?.tier ?? `owner`, // `tier`'s alias for extensions built before 2.43.0
            previewAddress: (url) => previewAddress(url),
        },
        workspace: {
            repos: () => host.repos(),
            capabilities: () => host.capabilities(),
            onDidChange: (listener) => {
                const stop = watch([() => host.repos(), () => host.capabilities()], () => listener());
                return track({ dispose: () => stop() });
            },
            project: () => projectScope.value,
            setProject: (project) => setProjectScope(project),
            onDidChangeProject: (listener) => {
                const stop = watch(projectScope, (value) => listener(value));
                return track({ dispose: () => stop() });
            },
            inProject: (path) => withinScope(path),
            onDidChangeRefs: (listener) => track(onRefsChanged(listener)),
            onDidChangeRepos: (listener) => track(onReposChanged(listener)),
            // Scoped to the approved manifest's paths, so an extension declaring nothing is never woken. An empty
            // declaration still returns a live Disposable, since sandboxPoll subscribes unconditionally.
            onDidChangeFiles: (listener) => track(onFilesChanged(declaredFilePaths, listener)),
            // Opens the tab, then on mobile only navigates to it, since the mobile workspace has no tab strip and
            // renders whichever diff `?diff=` names (same as WorkspaceMobile's openDiffNav).
            openDiff: (payload) => {
                // The gesture the extension reports, not a guess: a peek takes the strip's transient slot, a plain open
                // keeps its own tab.
                useWorkspaceTabs().openDiff(payload, payload.preview === true ? `preview` : `keep`);
                if (!useDevice().mobile.value) {
                    return;
                }
                const id = diffTabId(payload.key, payload.scope, payload.path);
                void navigation().push({ path: here(page.workspace()), query: { ...navigation().currentRoute.value.query, diff: id } });
            },
            // No navigation or focus change on either device: filling a tab is not a gesture the user made.
            fillDiff: (payload) => useWorkspaceTabs().fillDiff(payload),
            // Through this extension's gated client, so the manifest grant still applies and the answer arrives parsed.
            file: async (path) => {
                try {
                    const answer = await rpc.workspace.file({ path });
                    // Absent is the ordinary first state, not an error (see IntenticApi.workspace.file).
                    return answer.present ? answer.content : undefined;
                } catch (error) {
                    // A refused or unreachable read; still undefined, since an extension polling a file it lacks a
                    // grant for must not crash its own view, but logged, since the extension reads it as absent.
                    console.warn(`extension ${extensionId}: reading ${path} failed, answered as absent`, error);
                    return undefined;
                }
            },
            readJson: async <T>(path: string): Promise<T | undefined> => {
                const text = await api.workspace.file(path);
                if (text === undefined) {
                    return undefined;
                }
                const parsed = parseJsonOr(text, undefined);
                // Asserted, not validated, same contract as `sandbox.json<T>`: the caller names the shape it
                // expects. Checked only that it is a record, since a bare array or scalar would make every property
                // read undefined silently.
                return isRecord(parsed) ? (parsed as T) : undefined;
            },
            write: async (path, body) => {
                guardSandbox(`${rawRouteUrl(`POST /workspace/upload`)}?path=${encodeURIComponent(path)}`, { method: `POST` });
                await sandboxRaw(`POST /workspace/upload`, { query: { path }, input: body });
            },
        },
        processes: {
            status: (name): Promise<ProcessStatus> => sandboxRpc.extensions.processStatus(declaredProcess(name)),
            start: async (name) => {
                await sandboxRpc.extensions.processStart(declaredProcess(name));
            },
            stop: async (name) => {
                await sandboxRpc.extensions.processStop(declaredProcess(name));
            },
        },
        terminal: {
            open: (session) => useTerminalPanel().openFocused(session),
            openDevice: async ({ device, container, title }) => {
                // The stacks relay asks the card's native connection, even on a PC with WSL connections of its own.
                if (parseHostConnection(device).card !== device) {
                    throw new Error(`Use the computer's device card id to open a terminal.`);
                }
                const environment = HOST_NATIVE_ENVIRONMENT;
                const at = { device: hostConnectionKey(device, environment), environment, container, title: title ?? container ?? device };
                await openDeviceTerminal(at, remote, useDevice().mobile.value, navigation());
            },
            setOpen: (open) => useTerminalPanel().setOpen(open),
        },
        chat: {
            // Prefers the unified registry transcript, falling back to a history-session lookup for callers opening an
            // actual provider session. Both are a summons, so any window may show the result; each path broadcasts its
            // own way.
            openSession: (id) =>
                void (async () => {
                    const agents = useAgents();
                    if (agents.agentById(id) === undefined) {
                        await agents.loadArchived();
                    }
                    const agent = agents.agentById(id);
                    if (agent !== undefined) {
                        agents.open(agent);
                    } else {
                        const conversationId = uuid();
                        summonChat({
                            kind: `reveal`,
                            verb: `show`,
                            entries: [{ conversationId, sessionRef: id }],
                            focus: conversationId,
                            caret: false,
                        });
                    }
                })(),
            // Open (or focus) the docked chat for a fleet agent by its id, the same thing a card press on
            // the agents board does. The agent's conversation appears in the chat panel rather than
            // navigating away from the current view. Loads the archive if the agent is not in the live
            // roster yet (between a start and the first roster frame, or already archived).
            openAgent: (agentId) =>
                void (async () => {
                    const agents = useAgents();
                    if (agents.agentById(agentId) === undefined) {
                        await agents.loadArchived();
                    }
                    const agent = agents.agentById(agentId);
                    if (agent !== undefined) {
                        agents.open(agent);
                    }
                })(),
            /* A new chat with the workflow badge already set, `startAgent` is the same call "New agent" makes. */
            composeWorkflow: (workflowId) => {
                startAgent();
                useChat().active.value.workflowId.value = workflowId;
            },
            // The loop badge's half of the same handover: a new chat with the loop picked, waiting for the sentence that becomes its goal.
            composeLoop: (loopId) => {
                startAgent();
                useChat().active.value.loopId.value = loopId;
            },
            // The composer's own "Start from" draft (models/fleet/branches/branchStart.ts): the shared workspace stays on its main line.
            composeFrom: (from) => draftFromBranch({ repo: from.repo, branch: from.branch }),
            launchAgent: hostLaunchAgent,
        },
        // Nothing here is gated on a manifest permission: the extension never learns a credential or reaches a provider
        // route, only the selection the user made and the words for it.
        models: {
            // Both paths read the shell's own selection (shellModelPicking.ts), so an extension's Fix button and the
            // shell's own button always agree on what a click spends. `named` adds `accountLabel`, the field
            // PickedModel carries that AgentRunChoice does not.
            agentRun: (role) => {
                const choice = agentRunChoice(role);
                return named({
                    provider: choice.provider as AgentProvider,
                    model: choice.model,
                    harness: choice.harness as AgentHarness | undefined,
                    effort: choice.effort,
                    thinking: choice.thinking,
                    fast: choice.fast,
                });
            },
            // The shell's own reading (runServing.ts), the one the composer's Send books by.
            allowance: runAllowance,
            describe: (selection) =>
                named({
                    provider: selection.provider as AgentProvider,
                    model: selection.model,
                    account: selection.account,
                    harness: selection.harness as AgentHarness | undefined,
                    effort: selection.effort,
                    thinking: selection.thinking,
                    fast: selection.fast,
                }),
            // The Jobs page's own reading of the ladder (modelRungs.ts), each rung's models named as every other is here.
            rungs: () => modelRungs(named),
            pick: async (options) => {
                const choice = await shellModelPicking().pick(options);
                if (choice === undefined) {
                    return undefined;
                }
                return {
                    ...named({
                        provider: choice.provider as AgentProvider,
                        model: choice.model,
                        account: choice.account,
                        harness: choice.harness as AgentHarness | undefined,
                        effort: choice.effort,
                        thinking: choice.thinking,
                        fast: choice.fast,
                    }),
                    // The verb the panel ended with, for a picker opened over an attempt; `named` knows nothing of it.
                    ...(choice.resume !== undefined ? { resume: choice.resume } : {}),
                };
            },
        },
        // The shell's own Share panel (models/share-links/shareLinkAsk.ts), the one every file and chat surface opens; its
        // reads and writes are the app's, so they are not gated on the asking extension's manifest. Centred: an extension's
        // ask has no press of the app's to hang off.
        shareLinks: { open: (target) => askShareLink(target) },
        // Work, saves and receipts in the editor's own ledger, queue and lane, under the extension's own keys (sessionApi.ts).
        ...extensionSessionApi(extensionId, track),
        // The app's pages, and the way to each from a view (apiLinks.ts).
        ...linksApi,
        // `navigation().currentRoute` rather than `useRoute()`: an extension may read this outside any component's setup,
        // where `useRoute()` needs injection context; the ref stays reactive inside a computed either way.
        route: {
            query: () => flattenQuery(navigation().currentRoute.value.query),
            setQuery: (patch, options) => {
                const query = mergeQuery(navigation().currentRoute.value.query, patch);
                void (options?.push === true ? navigation().push({ query }) : navigation().replace({ query }));
            },
        },
        theme: {
            mode: () => scheme.value,
            onDidChange: (listener) => {
                const stop = watch(scheme, (value) => listener(value));
                return track({ dispose: () => stop() });
            },
        },
        audience: {
            current: () => audience.value,
            onDidChange: (listener) => {
                const stop = watch(audience, (value) => listener(value));
                return track({ dispose: () => stop() });
            },
        },
    };

    return { api, context: { extensionId, subscriptions } };
};
