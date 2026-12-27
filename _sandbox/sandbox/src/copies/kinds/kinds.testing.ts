import { createHash, createHmac } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { accessProfilesDocument, fileAccessProfiles } from "../../auth/principals/access-profiles-store.js";
import { doorTokensDocument, fileDoorTokens } from "../../auth/tokens/door-tokens.js";
import { announcingSaves, automationRunsDocument, automationsDocument, fileAutomationsStore } from "../../automations/automations-store.js";
import { credentialPolicyDocument, fileCredentialPolicy } from "../../capabilities/broker/broker-policy.js";
import { capabilitiesDocument, fileCapabilitiesStore, withSecretVault } from "../../capabilities/capabilities-store.js";
import { contributionRegistry } from "../../capabilities/contributions.js";
import { capabilitySecretsDocument, fileSecretVault } from "../../capabilities/credentials/secret-vault.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { type ServiceOverrides, services } from "../../harness/route-services.testing.js";
import { fileRolesStore, rolesDocument } from "../../roles/roles-store.js";
import { credentialGatesDocument, fileCredentialGates } from "../../secrets/credential-gates.js";
import { fileSecretHostGuards, secretHostGuardsDocument } from "../../secrets/guards/host-guards.js";
import { fileSecretProgramGuards, secretProgramGuardsDocument } from "../../secrets/guards/program-guards.js";
import { fileSecretMarks, secretMarksDocument } from "../../secrets/marks/secret-marks.js";
import { fileSecretNotes, secretNotesDocument } from "../../secrets/notes/secret-notes.js";
import { fileSandboxSecrets, sandboxSecretsDocument } from "../../secrets/sandbox-secrets.js";
import { fileSandboxSettingsStore, settingsDocument } from "../../settings/settings-store.js";
import { fileWorkflowsStore, workflowsDocument } from "../../workflows/workflows-store.js";
import { fakeFiles } from "../../workspace/workspace-slice.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import type { CopyKind, CopyListing, ListedItem, PackedItem, Placed } from "../kind.js";

// TWO SANDBOXES ON DISK AND WHAT THE ENGINE DOES BETWEEN THEM, small: a kind is listed and packed in one, its document
// goes as JSON and its folders are staged, and it is placed in the other. Every store a kind writes is the real one.

const roots: string[] = [];

export const removeSandboxes = async (): Promise<void> => {
    await Promise.all(roots.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })));
};

export interface TestSandbox {
    readonly dir: string;
    readonly work: string;
    readonly services: Services;
    /** What a kind keeps for its undo, so a test can look for what must not be in it. */
    readonly keeps: string;
}

const diskFiles = fakeFiles({
    read: async (path) => await readFile(path, "utf8").catch(() => undefined),
    write: async (path, text) => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text);
    },
    remove: async (path) => await rm(path, { recursive: true, force: true }),
    move: async (from, to) => {
        await mkdir(dirname(to), { recursive: true });
        await rename(from, to);
    },
});

export const sandboxAt = async (overrides: ServiceOverrides = {}): Promise<TestSandbox> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-copies-"));
    roots.push(dir);
    const [work, history, auth] = [join(dir, "work"), join(dir, "history"), join(dir, "auth")];
    await Promise.all([work, history, auth].map(async (path) => await mkdir(path)));
    const files = {
        sandboxSecrets: fileSandboxSecrets(join(auth, sandboxSecretsDocument.path)),
        credentialGates: fileCredentialGates(join(auth, credentialGatesDocument.path)),
        secretHostGuards: fileSecretHostGuards(join(auth, secretHostGuardsDocument.path)),
        secretProgramGuards: fileSecretProgramGuards(join(auth, secretProgramGuardsDocument.path)),
        secretNotes: fileSecretNotes(join(auth, secretNotesDocument.path)),
        secretMarks: fileSecretMarks(join(auth, secretMarksDocument.path)),
        credentialPolicy: fileCredentialPolicy(join(auth, credentialPolicyDocument.path)),
        doorTokens: fileDoorTokens(join(work, doorTokensDocument.path)),
        accessProfiles: fileAccessProfiles({ path: join(history, accessProfilesDocument.path) }),
        roles: fileRolesStore(join(work, rolesDocument.path)),
        workflows: fileWorkflowsStore(join(work, workflowsDocument.path)),
        automations: announcingSaves(fileAutomationsStore(join(work, automationsDocument.path), join(work, automationRunsDocument.path))),
        sandboxSettings: fileSandboxSettingsStore(join(work, settingsDocument.path)),
    };
    const manifest = fileCapabilitiesStore(join(work, capabilitiesDocument.path));
    const config = { ...testConfig, workspaceRoot: work, historyRoot: history };
    // Which fields of a card are secret is what its extension declares, read here as the daemon reads it.
    const connectors = async () => await contributionRegistry({ workspace: workspacePaths(work), files: diskFiles, config, capabilities: manifest });
    return {
        dir,
        work,
        keeps: join(history, "keeps"),
        services: services({
            workspace: workspacePaths(work),
            config,
            files: diskFiles,
            capabilities: withSecretVault(
                manifest,
                fileSecretVault(capabilitySecretsDocument, join(auth, capabilitySecretsDocument.path)),
                connectors,
            ),
            ...files,
            ...overrides,
        } as ServiceOverrides),
    };
};

const SALT = "one offer's salt";

export const LISTING: CopyListing = {
    fingerprint: (...parts) => {
        const mac = createHmac("sha256", SALT);
        for (const part of parts) {
            mac.update(`${String(part.length)}:`).update(part);
        }
        return mac.digest("hex");
    },
    signal: new AbortController().signal,
};

export const itemOf = async (kind: CopyKind, id: string): Promise<ListedItem | undefined> =>
    (await kind.list(LISTING)).find((item) => item.id === id);

/** How the engine reads the two sides of one item. */
export const stateOf = (theirs: ListedItem, ours: ListedItem | undefined): "new" | "same" | "changed" => {
    if (ours === undefined) {
        return "new";
    }
    if (theirs.parts !== undefined && ours.parts !== undefined) {
        return theirs.parts.every((part) => ours.parts?.includes(part)) ? "same" : "changed";
    }
    return theirs.fingerprint !== undefined && theirs.fingerprint === ours.fingerprint ? "same" : "changed";
};

export interface Carried {
    readonly packed: PackedItem;
    readonly placed: Placed;
    /** Placing it again, as after a crash: the same staged folders, the same kept folder. */
    readonly again: () => Promise<Placed>;
}

export const carry = async (
    from: CopyKind,
    to: { readonly kind: CopyKind; readonly at: TestSandbox },
    id: string,
    { credentials = true, job = "job" }: { readonly credentials?: boolean; readonly job?: string } = {},
): Promise<Carried> => {
    const { signal } = LISTING;
    const packed = await from.pack(id, { credentials, signal });
    const at = join(job, createHash("sha256").update(id).digest("hex").slice(0, 12));
    const staged = new Map<string, string>();
    for (const tree of packed.trees) {
        const path = join(to.at.dir, tree.onto === "workspace" ? "work" : "history", ".staging", at, tree.name);
        await mkdir(dirname(path), { recursive: true });
        await cp(tree.from, path, {
            recursive: true,
            verbatimSymlinks: true,
            filter: (source) => {
                const name = relative(tree.from, source).split(sep).join("/");
                return name === "" || tree.skip?.(name, false) !== true;
            },
        });
        staged.set(tree.name, path);
    }
    await packed.release?.();
    const document: unknown = JSON.parse(JSON.stringify(packed.document));
    const place = async (): Promise<Placed> =>
        await to.kind.place({
            id,
            document,
            tree: (name) => staged.get(name),
            credentials,
            keep: async (volume) => {
                const path = join(volume === "history" ? to.at.keeps : join(to.at.work, ".keeps"), at);
                await mkdir(path, { recursive: true });
                return path;
            },
            say: () => {},
            signal,
        });
    const placed = await place();
    await to.kind.settle?.();
    return { packed, placed, again: place };
};

/** The undo as the engine runs it: the payload read back from the job's JSON. */
export const takeBack = async (kind: CopyKind, id: string, placed: Placed): Promise<void> => {
    await kind.undo?.(id, JSON.parse(JSON.stringify(placed.undo)));
    await kind.settle?.();
};
