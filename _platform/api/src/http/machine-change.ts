import { API_BASE_PATH } from "@intentic/api-contract";
import type { MiddlewareHandler } from "hono";

/* THE ROUTES THAT CHANGE A HOSTED MACHINE AND WAIT FOR IT. A restart, a rollback or a rebuild's swap waits for the new
 * version's daemon to come up (minutes, sandbox/hosted/gate/daemon-health.ts), a wake for a heal or a judged start, a
 * provision for a machine to start, a tier change for a move. Bun closes a request that has sent nothing for its idle
 * timeout (10s by default) with no response at all, which cut the owner off from the answer, the reason a version was
 * put back included, while the change went on without them; these lift it for themselves. */
const MACHINE_CHANGE_PATHS = new Set([
    ...[`hosted-restart`, `hosted-rollback`, `hosted-rebuild`, `wake`, `hosted-provision`].map((route) => `${API_BASE_PATH}/sandbox/${route}`),
    `${API_BASE_PATH}/hosted-plan/tier`,
]);

// `Bindings` is Bun's server as Bun.serve hands it to `fetch`, of which only the per-request idle timeout is used; it is
// absent wherever the app is not served by Bun (the suites' app.request).
export type BunBindings = { readonly timeout?: (request: Request, seconds: number) => void } | undefined;

export const keepMachineChangesOpen =
    <E extends { Bindings: BunBindings }>(): MiddlewareHandler<E> =>
    async (c, next) => {
        if (MACHINE_CHANGE_PATHS.has(c.req.path)) {
            c.env?.timeout?.(c.req.raw, 0);
        }
        await next();
    };
