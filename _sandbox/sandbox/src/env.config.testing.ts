import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { repoRoot } from "@intentic/constants/node";
import type { Config } from "./env.config.js";

// Real first-party _extensions tree, so a capability fixture resolves against the manifests a sandbox reads. It holds the
// registry's extensions beside the image's (_extensions/delivery.json).
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

// historyRoot alone is diverted from its default, to a temp dir, so writes stay off the real workspace.
export const testConfig: Config = {
    workspaceRoot: WORKSPACE_ROOT,
    historyRoot: join(tmpdir(), "intentic-test-history"),
    extensionsDir: EXTENSIONS_DIR,
    // None: what the image bakes is no fixture of the tests that read a turn's skills.
    builtInSkillsDir: "",
    // None: a test that serves the editor's copy hands its own folder.
    editorCopyDir: "",
    agentAuthDir: "",
    logLevel: "silent",
    logPretty: false,
    idleStopMinutes: 0,
    zone: "",
    s2sPrivateHosts: false,
    connectToken: "",
    owner: { email: "" },
    syncPairToken: "",
    hostPairToken: "",
    hostPlatform: "",
    hostLabel: "",
    webOrigin: "",
    platform: { url: "", publicKey: "", identityKey: "", publicKeyPq: "", identityKeyPq: "" },
    intenticAgentTools: "",
    claudeCodeOauthToken: "",
    anthropicApiKey: "",
    openaiApiKey: "",
    cloudflareApiToken: "",
    translator: { url: "", token: "" },
    sandbox: {
        profile: "container",
        port: 8787,
        host: "0.0.0.0",
        publicUrl: "",
        vm: false,
        grant: "",
        allowUnauthenticated: false,
        name: "",
        image: "",
        baseImage: "",
        baseDigest: "",
        environmentHash: "",
        channel: "",
        previousImage: "",
        definitionSeed: "",
        devRoot: undefined,
        manager: undefined,
        composeCredentials: undefined,
        prewarm: false,
        projectDir: "",
    },
    // No edge to dial; loopback-only is a supported posture here, not a gap.
    ingress: { url: "" },
    preview: { port: 5173 },
    google: { clientId: "" },
    acmeDirectoryUrl: "",
    intenticAgentModel: "",
    rgPath: "",
    webqPluginDir: "",
    local: { port: 8788 },
};
