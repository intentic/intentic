import { parseJsonWith } from "@intentic/base/json";
import { RUNNER_FILES_PACK_HEADER, type RunnerFilesAsk, RunnerFilesPackSchema } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { provesOwner } from "../../seams/workload-stamp.js";
import { type DiskVerdict, judgeWithLedger, readDiskRoom } from "../../system/resources/storage/disk-room/disk-room.js";
import { readHistorySpace } from "../../system/resources/storage/checkout-admission.js";
import type { ParentFilesCall } from "./parent-files.js";

/* THE `bring` COMMAND'S HALF ON A RUNNER (2026-12-28): the turn's shell asks this daemon, which holds the runner's token,
   and this daemon asks the parent's files door (runner-files.routes.ts) for the conversation the turn proves it is. The
   archive passes through as it comes and is unpacked by the command itself, as the agent, in the agent's own view of the
   filesystem: nothing here writes a file. A pack this runner's disk has no room for is dropped before its first byte. */

export interface BringDeps {
    readonly runnerParent: { readonly current?: { readonly files?: ParentFilesCall } };
    readonly room: (bytes: number) => Promise<DiskVerdict>;
}

const said = (c: Context<AppEnv>, message: string, status: 403 | 404 | 409 | 502 | 507): Response => c.json({ ok: false, message }, status);

// The turn a bring is for, proven to this daemon, never a name alone (seams/workload-stamp.ts).
const provenTurn = (c: Context<AppEnv>): string | undefined => {
    const named = c.req.header("x-intentic-conversation") ?? "";
    return named !== "" && provesOwner(named, c.req.header("x-intentic-turn-proof")) ? named : undefined;
};

const answered = async (deps: BringDeps, c: Context<AppEnv>, response: Response): Promise<Response> => {
    const announced = response.headers.get(RUNNER_FILES_PACK_HEADER);
    const pack = announced === null ? undefined : parseJsonWith(decodeURIComponent(announced), RunnerFilesPackSchema);
    if (announced === null || pack === undefined) {
        return new Response(response.body, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "application/json" } });
    }
    const verdict = await deps.room(pack.bytes);
    if (!verdict.allowed) {
        await response.body?.cancel();
        return said(c, `It is ${Math.ceil(pack.bytes / 1e6)} MB and this runner has no room for it: ${verdict.reason}. Ask for a smaller part of it.`, 507);
    }
    return new Response(response.body, { headers: { "content-type": "application/zstd", [RUNNER_FILES_PACK_HEADER]: announced } });
};

/** One ask of the `bring` command, answered by the sandbox this runner works for. */
export const relayBring =
    (deps: BringDeps, ask: RunnerFilesAsk) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        if (deps.runnerParent.current === undefined) {
            return said(c, "This conversation runs in the sandbox itself, not on a runner: its files are already at their own paths here.", 409);
        }
        const conversationId = provenTurn(c);
        if (conversationId === undefined || deps.runnerParent.current.files === undefined) {
            return said(c, "Only a conversation's own turn brings files over, and this shell belongs to none.", 403);
        }
        const opened = await deps.runnerParent.current.files(ask, conversationId, await c.req.text(), c.req.raw.signal);
        switch (opened.kind) {
            case "opened":
                return await answered(deps, c, opened.response);
            case "not-placed":
                return said(c, "This conversation is this runner's own, so there is no other sandbox to bring files from.", 404);
            case "no-door":
                return said(c, "The sandbox this runner works for is on a version that does not hand files over yet: it needs an update.", 404);
            case "unreachable":
                return said(c, `The sandbox this runner works for did not answer (${opened.message}). Nothing was brought; ask again once it is back.`, 502);
        }
    };

export const bringRawRoutes = defineRawRoutes((services: Pick<Services, "runnerParent" | "workspace">) => {
    const deps: BringDeps = {
        runnerParent: services.runnerParent,
        room: async (bytes) => judgeWithLedger(await readDiskRoom(() => readHistorySpace(services.workspace.root, false)), bytes),
    };
    return { "POST /bring/list": relayBring(deps, "list"), "POST /bring/pack": relayBring(deps, "pack") };
});
