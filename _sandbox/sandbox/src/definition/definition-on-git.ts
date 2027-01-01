import { Coalescer } from "@intentic/base/async";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { defaultGit } from "@intentic/base/git";
import type { Services } from "../composition.js";
import { findSecrets } from "../git/remote/backup/backup-secrets.js";
import type { RefListener } from "../git/remote/ref-watch.js";
import { withRepoCommit } from "../seams/config-commits/settings-versions.js";
import { statePath, stateRelPath } from "../state-paths.js";
import { batchMatters } from "../workspace/watch/batch-relevance.js";
import { subscribeRepoChanges } from "../workspace/watch/repo-watch.js";
import { subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";
import { createDefinitions } from "./apply-definition.js";
import { DEFINITION_SOURCES } from "./definition.js";
import { workspaceRemoteUrl } from "./workspace-repo.js";

/* THE DEFINITION, KEPT ON GIT (2027-01-01). A sandbox pushed to git is backed up there, all but what the workspace's
   repository could not say: which repositories lie beside it and where each comes from, since it ignores them, and the Nix
   packages, which it leaves untracked. Its sandbox.toml says both, and was only ever made on a press. So it is a tracked
   file of the workspace's repository, written and committed as the other settings are, and git has all a new sandbox is
   made from.

   - Only where the workspace has a remote: a commit of its own in a fresh workspace would stop one from arriving there.
   - Written when what this sandbox would say of itself changes, never because the file reads otherwise: two sandboxes that
     share a workspace's repository would else write over each other for ever.
   - Never with something the push's secret check would hold, which would hold back everything else with it. */

const PATH = stateRelPath(".intentic/config/sandbox.toml");
const NIX = `${stateRelPath(".intentic/config/nix/")}/`;
// How long changes gather before the definition is worked out again: it asks git of every repository.
const GATHER_MS = 10 * 60_000;

const HEADER = `# Written by this sandbox, and again whenever it changes: an edit here is lost.
# A new sandbox made from this file has the repositories, tools and settings. Conversations and secrets are not on git.
`;

/** Writes the definition where it changed and commits it; true when it did. One call at a time. */
export const definitionOnGit = (services: Services): (() => Promise<boolean>) => {
    const path = statePath(services.workspace.root, ".intentic/config/sandbox.toml");
    // What this sandbox last said of itself, whatever the file came to hold since.
    let said: string | undefined;
    const put = async (text: string): Promise<boolean> => {
        if ((await readTextIfExists(path)) === text) {
            return false;
        }
        const secrets = findSecrets([{ path: PATH, created: true, lines: text.split("\n").map((line, at) => ({ text: line, line: at + 1 })) }]);
        if (secrets.length > 0) {
            services.logger.warn({ findings: secrets.map(({ line, rule }) => ({ line, rule })) }, "definition: it reads as holding a credential, so git keeps the one before it");
            return false;
        }
        await writeFileAtomic(path, text);
        return await withRepoCommit(services, "root", defaultGit, (_dir, commit) => commit([PATH], "Settings: sandbox.toml"));
    };
    return async () => {
        if ((await workspaceRemoteUrl(services.workspace.root)) === undefined) {
            return false;
        }
        const text = `${HEADER}${(await createDefinitions(services).derive()).toml}`;
        const wrote = text !== said && (await put(text));
        said = text;
        return wrote;
    };
};

const feedsDefinition = (path: string): boolean => DEFINITION_SOURCES.includes(path) || path.startsWith(NIX);

/** Keeps it from now on, until the returned stop: looked at once the boot is through with the repositories, then after a
 *  change to what it is made from, a repository that came or went, and a main line or a remote that moved. */
export const startDefinitionOnGit = (services: Services, subscribeRefChanges: (heard: RefListener) => () => void, gatherMs = GATHER_MS): (() => void) => {
    const keep = definitionOnGit(services);
    let writing: Promise<unknown> = Promise.resolve();
    const gathered = new Coalescer<true>(gatherMs, () => {
        writing = writing.then(keep).catch((err: unknown) => services.logger.warn({ err }, "definition: could not keep it on git; the next change tries again"));
    });
    const moved = (): void => gathered.add(true);
    const stops = [
        subscribeWorkspaceChanges((paths) => {
            if (batchMatters(paths, feedsDefinition)) {
                moved();
            }
        }),
        subscribeRepoChanges(moved),
        subscribeRefChanges((_repos, conversations) => {
            if (conversations === undefined) {
                moved();
            }
        }),
        () => gathered.dispose(),
    ];
    void services.boot.opened("agents").then(moved);
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
