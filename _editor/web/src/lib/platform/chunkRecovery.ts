import { type ChunkAssetStatus, type ChunkReloadDecision, setChunkReloadGuard } from "@intentic/ui/chunk";
import { isOutageStatus, platformHealth } from "./platformHealth";
import { isStaleBuild } from "../../app/appUpdate";
import { buildId } from "../../app/buildEpoch";
import { localFace, sandboxFace } from "../../app/environments/local";

// ORIGIN-AWARE CHUNK RECOVERY. A failed dynamic import means one of two very different things:
// - a redeploy moved the build's asset hashes (404, or build.json now names another build): reloading once picks up the
//   new shell and fixes it;
// - the editor's origin (app.intentic.dev) is down or unreachable (Cloudflare 530, 502–599, offline): reloading only
//   re-serves the same cached shell from public/sw.js, drops the reader's state, and fails on the exact same chunk again.
// This guard checks build.json (which sw.js never intercepts) when Resource Timing did not already prove a 404, so an
// outage never triggers a reload and immediately surfaces the offline notice instead.

// Short: a healthy origin or edge copy answers build.json in milliseconds; a hung origin must not freeze the click.
const BUILD_PROBE_TIMEOUT_MS = 3_000;

interface DeployedBuild {
    readonly status: number;
    readonly buildId?: string;
}

const online = (): boolean => globalThis.navigator?.onLine !== false;

const probeDeployedBuild = async (): Promise<DeployedBuild> => {
    const response = await fetch(`${import.meta.env.BASE_URL}build.json`, {
        cache: `no-store`,
        credentials: `omit`,
        signal: AbortSignal.timeout(BUILD_PROBE_TIMEOUT_MS),
    });
    if (!response.ok) {
        return { status: response.status };
    }
    try {
        const body = (await response.json()) as { buildId?: unknown };
        const id = typeof body.buildId === `string` && body.buildId !== `` ? body.buildId : undefined;
        return id === undefined ? { status: response.status } : { status: response.status, buildId: id };
    } catch {
        // allow(silent-catch): malformed build.json leaves buildId unknown rather than treating a 200 host as down.
        return { status: response.status };
    }
};

/**
 * Decides whether a failed chunk load should reload the page (`reload`), retry the dynamic import once (`retry`), or
 * fail cleanly without reloading (`skip`).
 */
export const decideChunkReload = async (status: ChunkAssetStatus): Promise<ChunkReloadDecision> => {
    if (!online()) {
        platformHealth.noteUnreachable();
        return `skip`;
    }
    // The origin answered and explicitly said the hashed file is gone: a real deploy, no probe needed.
    if (status.hasMissingAsset) {
        return `reload`;
    }
    let answer: DeployedBuild;
    try {
        answer = await probeDeployedBuild();
    } catch {
        // allow(silent-catch): an unanswered probe means the editor's origin cannot be reached, so reloading cannot help.
        platformHealth.noteUnreachable();
        return `skip`;
    }
    if (isOutageStatus(answer.status)) {
        platformHealth.noteStatus(answer.status);
        return `skip`;
    }
    if (answer.status >= 200 && answer.status < 300) {
        // Different build (from the origin or the edge copy): reloading picks it up. Same build: origin is answering
        // right now, so a single retry recovers a brief blip without throwing away the open workspace.
        return isStaleBuild(buildId(), answer.buildId) ? `reload` : `retry`;
    }
    // Anything else (e.g. a host serving no build.json at all, 404): keep the single guarded reload.
    return `reload`;
};

/**
 * Installs the origin-aware chunk-recovery guard for production builds served over the network. Dev builds (where Vite
 * re-optimizes deps under an open tab) and the desktop app's bundled faces (served from local files) need none.
 */
export const installWebChunkRecovery = (): void => {
    if (localFace() !== undefined || sandboxFace() || buildId() === `dev`) {
        return;
    }
    setChunkReloadGuard({
        allowSync: () => online() && !platformHealth.down.value,
        check: decideChunkReload,
    });
};
