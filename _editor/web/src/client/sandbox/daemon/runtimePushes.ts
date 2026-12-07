import { sandboxRef } from "@intentic/extension-api";
import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";

/* WHAT THE DAEMON PUSHES, AND WAITING FOR IT. The runtime domains the active daemon says it pushes on `runtimeChanged`
   (its /events hello's `pushes`), and a wait on the next frame naming one. A read a pushed domain reaches is read again
   on its frame (systemEvents.ts) and never on a timer; `floorUnlessPushed` is the one place a timer survives, for a daemon
   that names no such domain. Sandbox-scoped like the route list beside it. */

// Undefined until a hello names them, which is also every daemon from before the field: it pushes none of the domains a
// page waits on with this.
const advertised = sandboxRef<readonly string[] | undefined>(() => undefined);

// Called on every hello frame.
export const setPushedDomains = (domains: readonly string[] | undefined): void => {
    advertised.value = domains;
};

/** Whether the active daemon pushes `domain`: reactive, so a computed reading it follows a reconnect onto another build. */
export const pushesDomain = (domain: RuntimeDomain): boolean => advertised.value?.includes(domain) === true;

/**
 * The timer a read keeps only while the daemon does not push `domain`: `false` (no timer) once it does, `everyMs`
 * otherwise. Read inside a computed or a `refetchInterval` function, so the answer follows the hello.
 */
// allow(compat-untagged): retired by the daemon's own word (its hello's `pushes`), not a release number; the first release to push each domain is not cut yet
export const floorUnlessPushed = (domain: RuntimeDomain, everyMs: number): number | false => (pushesDomain(domain) ? false : everyMs);

type Heard = (domains: readonly string[]) => void;
// allow(module-state): the waits on the next frame, fed by the one /events handler (systemEvents.ts)
const listeners = new Set<Heard>();

/** The /events handler's word that these domains moved; a reconnect says every domain, since a frame may have been missed. */
export const heardRuntimeDomains = (domains: readonly string[]): void => {
    for (const listener of listeners) {
        listener(domains);
    }
};

/** Resolves on the next frame naming `domain` (or a reconnect), or once `signal` aborts; never rejects. */
export const nextRuntimeChange = (domain: RuntimeDomain, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
        const done = (): void => {
            listeners.delete(heard);
            signal?.removeEventListener(`abort`, done);
            resolve();
        };
        const heard: Heard = (domains) => {
            if (domains.includes(domain)) {
                done();
            }
        };
        if (signal?.aborted === true) {
            resolve();
            return;
        }
        listeners.add(heard);
        signal?.addEventListener(`abort`, done, { once: true });
    });
