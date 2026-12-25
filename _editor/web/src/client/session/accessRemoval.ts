import type { SandboxSummary } from "@intentic/api-contract";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { procedurePath } from "@intentic/sandbox-contract/protocol/routes";
import { loadContract } from "../sandbox/daemon/contract";
import { fetchAs, type SandboxBearer } from "./sessionCall";

/** Takes the bearer's identity off `sandbox`: an owner retires the sandbox's access, anyone else gives up their own row. */
export const removalRequest = async (sandbox: SandboxSummary, base: string, bearer: SandboxBearer): Promise<Response> => {
    const [method, path] =
        sandbox.tier === `owner`
            ? [`POST`, rawRouteUrl(`POST /system/access/disable`)]
            : [`DELETE`, procedurePath((await loadContract()).sandboxContract.members.leave)];
    // allow(daemon-doors): aimed at the address of a sandbox that is not the active one, with that sandbox's own bearer, so
    // the active session and target the client carries would be the wrong ones.
    // A member's row carries no connect token, and the daemon it reaches is bound already: nothing to send.
    const target = { sandboxId: sandbox.id, base: base.replace(/\/$/, ``), connectToken: sandbox.token ?? undefined };
    return fetchAs(target, bearer, path, { method, signal: AbortSignal.timeout(10_000) });
};
