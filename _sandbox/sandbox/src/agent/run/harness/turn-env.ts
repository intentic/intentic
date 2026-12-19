import type { Services } from "../../../composition.js";
import { documentSearchEnv } from "../../../derived/search-env.js";
import { extensionEnvOf } from "../../../extensions/extension-env.js";
import { extensionBinDirsOf } from "../../../capabilities/extension-inventory/installed-extensions.js";
import { cliEnvOf } from "../../../capabilities/cli-env.js";
import { agentCommitEnv } from "../../../git/attribution/commit-attribution.js";
import { turnPathWithNix } from "../../../environment/nix/nix-profile.js";
import { nixProfileEnv } from "../../../environment/nix/nix-profile-env.js";
import { activeDiskPressure, underDiskPressure } from "../../../system/resources/storage/disk-pressure.js";
import type { SandboxMode } from "@intentic/sandbox-contract/schemas/sandbox-mode";

// Where this conversation's ssh asks for signatures (broker/ssh-agent.ts): set over whatever the daemon's own environment
// says, so a turn never reaches the owner's socket. Absent while the sandbox holds no key, so a sandbox without ssh
// machines binds nothing; a key added mid-conversation is reachable from its next turn.
const sshAgentEnv = async (services: Services, conversationId: string | undefined): Promise<Record<string, string>> => {
    // allow(silent-catch): an unreadable key store holds nothing this turn could sign with.
    if ((await services.sshKeys.aliases().catch((): readonly string[] => [])).length === 0) {
        return {};
    }
    const socket = await services.sshAgent.forConversation(conversationId);
    return socket === undefined ? {} : { SSH_AUTH_SOCK: socket };
};

// LEAN RUST BUILDS (2026-11-03): one shinobi checkout's dependency artifacts were 15 GB of a 32 GB target, most of it
// debug info. Line tables keep a backtrace's file and line; Cargo reads a profile from the environment over Cargo.toml's.
// Switched on by the sandbox itself while the disk is short (system/resources/storage/disk-pressure.ts underDiskPressure), once
// an owner's switch (`leanRustBuilds`, until 2026-12-19). A debugger sees no local variables in a debug build made this way.
export const leanRustEnv = (on: boolean): Record<string, string> =>
    on ? { CARGO_PROFILE_DEV_DEBUG: "line-tables-only", CARGO_PROFILE_TEST_DEBUG: "line-tables-only" } : {};

// RUST INCREMENTAL OFF (2026-11-24, disk I/O audit on rog): shinobi-society's Rust builds wrote 173 GB of the engine's
// 197 GB in 4.3 h; each checkout's `target/debug/incremental/` held 0.15-12 GB, rewritten on every compile, and sccache
// cannot cache a crate compiled incrementally. Cargo reads CARGO_INCREMENTAL over a profile's `incremental`.
// Likewise on under disk pressure, once `rustIncrementalOff`: one big crate edited and rebuilt in the same checkout then
// recompiles whole.
export const rustIncrementalEnv = (off: boolean): Record<string, string> => (off ? { CARGO_INCREMENTAL: "0" } : {});

// HOW THE SANDBOX RUNS, for what a turn's shell runs rather than what its model reads (that is TurnPolicy.handsOff). Set
// only while it runs hands-off, so a hands-on turn's environment is what it always was. The git shim (bin/guard-shims/git)
// reads it to refuse a `git push` from a conversation's own checkout, which would put work on the remote before it is
// accepted; a person's terminal is not a turn and never carries it.
export const SANDBOX_MODE_ENV = "INTENTIC_SANDBOX_MODE";
export const sandboxModeEnv = (mode: SandboxMode): Record<string, string> => (mode === "hands-off" ? { [SANDBOX_MODE_ENV]: mode } : {});

// The environment a turn's shell runs with: connected cli capabilities' variables (credential-gateway addresses for every
// brokered card, the credential itself only for one delivered raw), extension settings env, extension bin dirs on PATH,
// the conversation's own ssh agent socket, the ripgrep config that makes `rg` search documents, lean Rust builds
// while the disk is short, the sandbox's mode when it runs hands-off, and the identity its own commits sign with.
// Shared by streamAgent and the watch restore in agent/watchers.ts so both derive the same environment. Read live, never
// stored, so a rotated or revoked credential is always current. `conversationId` is whose requests the gateway addresses
// and the ssh agent answer to: its gates, its cards, its ledger rows, and whose commit identity its commits carry.
export const turnCliEnv = async (services: Services, conversationId: string | undefined): Promise<Record<string, string>> => {
    const gateway = { sessions: services.brokerSessions, origin: services.gatewayOrigin, conversationId };
    const delivery = async (capability: string) => (await services.credentialPolicy.of(capability)).delivery ?? "gateway";
    // cli capabilities contribute their variables; `contributes.settings.env` extensions add theirs too.
    const settings = await services.sandboxSettings.get();
    const shortOfDisk = underDiskPressure(activeDiskPressure());
    const env = {
        // What the Nix profile's packages ask for (ANDROID_HOME, …), first so everything below wins, and only where the
        // daemon's own environment sets nothing (environment/nix/nix-profile-env.ts).
        ...(await nixProfileEnv(process.env)),
        ...(await cliEnvOf(services, { gateway, delivery })),
        ...(await extensionEnvOf(services)),
        ...(await sshAgentEnv(services, conversationId)),
        // `rg` reading documents through fileq, while the keeper keeps their shadows (derived/search-env.ts).
        ...(await documentSearchEnv(settings.documentSearch)),
        ...leanRustEnv(shortOfDisk),
        ...rustIncrementalEnv(shortOfDisk),
        ...sandboxModeEnv(settings.mode),
        // Who its own `git commit` signs as: the person it works for, when the owner's policy names people, else the agent.
        ...(await agentCommitEnv(services, settings.commitAttribution, conversationId)),
    };
    // Extensions shipping `contributes.bin` get their bin dir prepended so the tool resolves by name, and the sandbox's
    // Nix profile goes before Debian's dirs (environment/nix/nix-profile.ts), read on each turn so a switch needs no restart.
    const binDirs = await extensionBinDirsOf(services);
    const inherited = process.env["PATH"] ?? "";
    const path = await turnPathWithNix([...binDirs, inherited].filter((entry) => entry !== "").join(":"));
    if (path !== inherited) {
        env["PATH"] = path;
    }
    return env;
};
