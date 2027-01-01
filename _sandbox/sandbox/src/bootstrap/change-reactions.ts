import { join, relative } from "node:path";
import { liveTurnConversations } from "../conversations/actor/conversation-holdings.js";
import { startDefinitionOnGit } from "../definition/definition-on-git.js";
import { startVanishedRepoSweep } from "../conversations/registry/vanished/vanished-repos.js";
import { capabilitiesDocument } from "../capabilities/capabilities-store.js";
import { invalidateContributions } from "../capabilities/contributions.js";
import { extensionsRoot, workspaceExtensionsRoot } from "../capabilities/extension-dirs.js";
import { extensionDevDocument } from "../capabilities/extension-inventory/extension-dev.js";
import { createShadowKeeper } from "../derived/shadow-keeper.js";
import { extensionEnablementDocument } from "../capabilities/extension-inventory/extension-enablement.js";
import { followExtensionDirs } from "../extensions/extension-processes.js";
import { settlePendingExtensions } from "../extensions/unasked-extensions.js";
import { onListenerStatusMoved } from "../capabilities/status/listener-status.js";
import { onSettingsFileChange, settingsDocument } from "../settings/settings-store.js";
import { startRefWatch, subscribeRefChanges } from "../git/remote/ref-watch.js";
import { convergeSharedConfig } from "../git/remote/repo-git-dirs.js";
import { shareMainLines } from "../runners/runner-follow.js";
import { nixDeclarationFollower } from "../runners/runner-nix.js";
import { shareRunnerRules } from "../runners/runner-rules.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { batchMatters, gitMatters } from "../workspace/watch/batch-relevance.js";
import { startRepoWatch, subscribeRepoChanges } from "../workspace/watch/repo-watch.js";
import { startWorkspaceWatch, subscribeUnwatchedWrites, subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";
import { closeCheckoutFollow } from "../workspace/watch/checkout-follow.js";
import type { BootPhase } from "./boot-phase.js";
import { syncChangeFeed } from "../hosts/sync/sync-changes.js";
import { inBackground } from "../system/background-git.js";
import { startNeedsYouPush } from "../system/needs-you/needs-you-push.js";
import { startWorkOverlap } from "../conversations/overlap/overlap-watch.js";
import { landOnceCleared } from "../conversations/land/rest/cleared-land.js";
import { startQuietSave } from "../conversations/land/saves/quiet-save.js";

// Three watchers, none of which sees what the others see: files (ignores .git), repos (clones and deletions), refs.
// Nothing polls. Each starts under its own name, so the git its reactions run is counted as that watch's
// (`bg ref-watch › agents.standings`, system/background-git.ts). (netd's per-checkout change counts are a fourth feed, but one that answers status reads,
// git/feed/checkout-feed.ts, and moves none of the reactions here.)

// Every workspace path an installed extension's code or switches live under, in the watcher's own relative spelling,
// taken from the documents and directories that own them: a hand edit there moves the extension like an install does.
const extensionSourceOf = (root: string): ((path: string) => boolean) => {
    const dirs = [workspaceExtensionsRoot(root), extensionsRoot(root)].map((dir) => `${relative(root, dir)}/`);
    const files = new Set([extensionEnablementDocument.path, extensionDevDocument.path]);
    return (path) => files.has(path) || dirs.some((dir) => path.startsWith(dir));
};

// After boot has done its own work: the keeper's first sweep stats every document in the tree.
const SHADOW_SWEEP_DELAY_MS = 60_000;

// Every document in the main tree keeps a searchable text shadow (derived/shadow-keeper.ts): a sweep after boot, then
// the watcher's batches, and a sweep when the setting is switched back on. Container daemon only, which owns the tree.
const startShadowKeeper = ({ logger, services, shutdown }: Pick<BootPhase, "logger" | "services" | "shutdown">): void => {
    const keeper = createShadowKeeper({
        root: services.workspace.root,
        enabled: async () => (await services.sandboxSettings.get()).documentSearch,
        logger,
    });
    shutdown.push(() => keeper.stop());
    shutdown.push(
        subscribeWorkspaceChanges((paths) => {
            keeper.changed(paths);
            if (paths.includes(settingsDocument.path)) {
                void keeper.reconsider();
            }
        }),
    );
    const first = inBackground("shadow-keeper", () => setTimeout(() => void keeper.sweep(), SHADOW_SWEEP_DELAY_MS));
    first.unref();
    shutdown.push(() => clearTimeout(first));
};

export const startChangeReactions = ({ logger, role, services, shutdown, traits }: BootPhase): void => {
    // Built once, not per change batch.
    const extensionSource = extensionSourceOf(services.workspace.root);
    shutdown.push(inBackground("workspace-watch", () => startWorkspaceWatch(services.workspace.root, logger)));
    // The folders readers follow in conversations' own copies (workspace.followCheckout), let go with the shared watch.
    shutdown.push(closeCheckoutFollow);
    shutdown.push(subscribeWorkspaceChanges(services.workspaceTreeChanged));
    shutdown.push(subscribeUnwatchedWrites(() => services.workspaceTreeChanged([])));
    // A paired device's file sync asks for a cycle when this moves, instead of rescanning the tree on a timer (hosts/sync/sync-changes.ts).
    shutdown.push(subscribeWorkspaceChanges(syncChangeFeed.batch));
    // Loaded code can't be unloaded, so a debounced restart is the reload; one that declares new powers waits for approval
    // again, and keeps none of its processes meanwhile.
    shutdown.push(
        subscribeWorkspaceChanges((paths) => {
            // The capability manifest names the installed extensions, so a hand edit to it moves the inventory too.
            if (paths.some((path) => extensionSource(path) || path === capabilitiesDocument.path)) {
                invalidateContributions();
            }
            if (paths.some(extensionSource)) {
                services.extensionBackend.restart();
                // Approved where the owner's guardrails allow it, else what pending ones run is stopped (unasked-extensions.ts).
                void settlePendingExtensions(services, () => liveTurnConversations(services.conversations).map((run) => run.conversationId));
            }
            // Idempotent, so the dev routes' own write passing through here moves nothing twice.
            if (paths.includes(extensionDevDocument.path)) {
                void followExtensionDirs(services);
            }
        }),
    );
    // A package added to this sandbox's Nix declaration reaches its runners now, not at their next connect.
    shutdown.push(subscribeWorkspaceChanges(nixDeclarationFollower(services)));
    // As do its settings, privacy shield and guardrails, the moment one is saved.
    shutdown.push(shareRunnerRules(services, (listener) => onSettingsFileChange(services.sandboxSettings, listener)));
    if (role.container) {
        startShadowKeeper({ logger, services, shutdown });
    }
    if (role.container && traits.ownsMainLines) {
        // A hands-off sandbox saves the owner's own edits once the main tree has gone quiet (conversations/land/saves/quiet-save.ts).
        shutdown.push(startQuietSave(services));
    }
    shutdown.push(inBackground("repo-watch", () => startRepoWatch(services.workspace.root, logger)));
    shutdown.push(inBackground("ref-watch", () => startRefWatch(services.workspace.root, subscribeRepoChanges, logger)));
    // And where its main lines are, so they fetch what moved before a turn waits for it.
    shutdown.push(shareMainLines(services, subscribeRefChanges));
    // Everything a land standing is measured against outside the registry: refs (main's HEAD, agent tips) and the main
    // checkouts' files (a landed path discarded, a blocking edit cleared), told apart because only some standings read
    // files at all.
    shutdown.push(
        services.agents.watchStandings((changed) => {
            const stops = [
                subscribeRefChanges(() => changed("refs")),
                subscribeWorkspaceChanges((paths) => {
                    if (batchMatters(paths, gitMatters)) {
                        changed("files");
                    }
                }),
                subscribeUnwatchedWrites(() => changed("files")),
            ];
            return () => {
                for (const stop of stops) {
                    stop();
                }
            };
        }),
    );
    if (role.container && traits.ownsMainLines) {
        // A land refused over uncommitted edits runs again once a standing says they are gone (conversations/land/rest/cleared-land.ts).
        shutdown.push(inBackground("cleared-lands", () => landOnceCleared(services)));
        // What a new sandbox is made from, kept in the workspace's repository as it changes (definition/definition-on-git.ts).
        shutdown.push(inBackground("definition-on-git", () => startDefinitionOnGit(services, subscribeRefChanges)));
    }
    shutdown.push(inBackground("vanished-repos", () => startVanishedRepoSweep(services, subscribeRepoChanges)));
    // Which files each conversation has in flight, and held work that stopped merging into its line (conversations/overlap/).
    // A runner's conversations are held and landed at its parent, which watches them there.
    if (role.container && traits.ownsMainLines) {
        shutdown.push(inBackground("work-overlap", () => startWorkOverlap(services, subscribeRefChanges)).stop);
    }
    // A repo cloned mid-session gets the settings boot gave the rest, not a boot later.
    if (traits.relocateGitDirs) {
        shutdown.push(
            subscribeRepoChanges((repos) => {
                for (const repo of repos) {
                    void convergeSharedConfig(join(services.workspace.root, repo)).catch((error: unknown) =>
                        logger.warn({ err: error, repo }, "could not converge a repository's shared config, a terminal's git may see mode-only edits"),
                    );
                }
            }),
        );
    }
    shutdown.push(startNeedsYouPush(subscribeRefChanges));
    // A gateway's live status is half of what the Activity view shows, and it has no file to watch.
    shutdown.push(onListenerStatusMoved(() => publishRuntimeChange("activity")));
};
