// Docker's answer for a container that is gone, as testcontainers passes it on.
const GONE = /no such container/iu;

/** Starts a testcontainers container, once more if a container vanished under the start. The one that does is
 *  testcontainers' own cleanup helper (Ryuk), started before a process's first container: it quits when Docker stalls and
 *  removes itself, so its next inspect is a 404 (omen, 2026-12-29, a 7 s stall of the Docker VM). testcontainers makes a
 *  new helper on the next start. A suite's own container stays when it exits, so one that fails to boot still fails. */
export const startContainer = async <T>(start: () => Promise<T>): Promise<T> => {
    try {
        return await start();
    } catch (error) {
        const reason = String(error);
        if (!GONE.test(reason)) {
            throw error;
        }
        process.stderr.write(`testcontainers: ${reason.trim()}, starting again\n`);
        return start();
    }
};
