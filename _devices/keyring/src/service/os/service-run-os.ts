import { AsyncLocalStorage } from "node:async_hooks";
import { chmod, readdir, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { keyringPaths } from "../../address.js";
import { fileAudit } from "../../audit.js";
import { BackendReader } from "../../backends.js";
import { serialConsent } from "../../consent/consent.js";
import { osConsent, type ScreenAnswer, type ScreenPrompt } from "../../consent/consent-os.js";
import { Keyring, type KeyringDeps } from "../../core.js";
import { fetchSandboxKeys } from "../../keyring-fetch.js";
import { loadKeys, saveKeys } from "../../keys.js";
import { type Caller, COMFORT_SETTINGS, isComfort } from "../../passwords/callers.js";
import { KEYRING_LINE_MAX } from "../../protocol.js";
import type { Runner } from "../../run.js";
import { answerRequestLine } from "../../server.js";
import { noTypist } from "../../typing/typist.js";
import { openDocument, readVaultFile, unwrapPassphrase, type VaultFile, writeVaultFile } from "../../vault.js";
import { KEYRING_VERSION } from "../../version.js";
import { newRecoveryKey } from "../recovery.js";
import { ServiceKey } from "../service-key.js";
import { serviceLog } from "../service-run.js";
import { fileStanding, secretSeal, STANDING_FILE } from "../standing.js";

// PASSWORDS AS A PART OF INTENTIC OS (2026-12-30): `intentic-keyring service os`, which the system starts as an account of
// its own when somebody asks something, and which ends once nobody has for a while. Every program reaches it by one public
// socket that is the system's (base/passwords.blood): the system looks at who is at the other end, and passes the request on
// here with the one word that says it, `screen` or `program` (passwords/callers.ts).
//
// There is nothing to install and nothing to set up. The first request makes the vault, in Comfort, its key kept by the
// service's own secret in a folder only this account reads, on a disk the PC's chip keeps closed to anybody without it.
//
// One connection carries one request: a line that says who asks, the request's line, and the answer's. In Secure a line
// that begins with `?` may come before the answer: the system asks for the passphrase on its own screen and says what was
// typed there.

const WordSchema = z.enum(["screen", "program"]);
const TypedSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("typed"), text: z.string().max(1024) }),
    z.object({ kind: z.literal("recovery-key") }),
    z.object({ kind: z.literal("cancelled") }),
    z.object({ kind: z.literal("unavailable") }),
]);

interface Asking {
    readonly caller: Caller;
    readonly prompt: ScreenPrompt;
}

/** The lines of a connection as they come, one at a time. Undefined once the other end is gone. */
const linesOf = (socket: Socket): (() => Promise<string | undefined>) => {
    let buffered = "";
    let gone = false;
    let wake = (): void => undefined;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
        buffered += chunk;
        if (buffered.length > KEYRING_LINE_MAX + 64) {
            socket.destroy();
        }
        wake();
    });
    const ended = (): void => {
        gone = true;
        wake();
    };
    socket.on("end", ended);
    socket.on("error", ended);
    socket.on("close", ended);
    return async () => {
        for (;;) {
            const end = buffered.indexOf("\n");
            if (end !== -1) {
                const line = buffered.slice(0, end);
                buffered = buffered.slice(end + 1);
                return line;
            }
            if (gone) {
                return undefined;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    };
};

const answerOf = (line: string | undefined): ScreenAnswer => {
    if (line === undefined) {
        return { kind: "cancelled" };
    }
    try {
        return TypedSchema.parse(JSON.parse(line));
    } catch {
        // the system says one of four things; anything else is not a yes
        return { kind: "unavailable" };
    }
};

export interface OsServiceOptions {
    readonly dir: string;
    readonly door: string;
    readonly runner: Runner;
    // How long nobody has to ask before it ends, and what ends it.
    readonly idleMs?: number;
    readonly onIdle?: () => void;
    readonly overrides?: Partial<Pick<KeyringDeps, "fetchKeys" | "scrypt" | "now">>;
}

const IDLE_MS = 120_000;

/** How the folder begins that the system puts what a backup held in (base/vault/vault.blood): a vault and the secret that opens it. */
const RETURNED = "returned-";

const takeInReturned = async (keyring: Keyring, serviceKey: ServiceKey, from: string): Promise<void> => {
    const file = await readVaultFile(join(from, "vault.json"));
    const [theirs, own] = [await new ServiceKey(join(from, "service-key.json"), from).open(), await serviceKey.open()];
    if (file === undefined || theirs === undefined || own === undefined) {
        throw new Error("it does not open");
    }
    await keyring.takeIn(openDocument(theirs, file.sealed), own);
    theirs.fill(0);
    own.fill(0);
    await rm(from, { recursive: true, force: true });
};

/** Takes in what backups brought back since it was last asked, one at a time. One that fails stays, and is tried again at the next start. */
const returnedTaker = (keyring: Keyring, serviceKey: ServiceKey, dir: string, log: (text: string) => void): (() => Promise<void>) => {
    const failed = new Set<string>();
    let last = Promise.resolve();
    const takeAll = async (): Promise<void> => {
        for (const name of await readdir(dir)) {
            if (!name.startsWith(RETURNED) || failed.has(name)) {
                continue;
            }
            // Whatever is wrong with a backup, what this PC keeps is there.
            await takeInReturned(keyring, serviceKey, join(dir, name)).catch((error: unknown) => {
                failed.add(name);
                log(`a backup's passwords were not taken in: ${errorMessage(error)}`);
            });
        }
    };
    return async () => await (last = last.then(takeAll));
};

/** The vault made at the first request, its recovery key told to nobody: what opens it is the service's own secret. */
const setUpOnce = async (keyring: Keyring, serviceKey: ServiceKey, path: string, dir: string): Promise<void> => {
    if ((await readVaultFile(path)) !== undefined) {
        return;
    }
    const recovery = newRecoveryKey();
    const made = await keyring.handle({ op: "setup", passphrase: recovery, hello: false });
    const file = await readVaultFile(path);
    const key = file === undefined ? undefined : await unwrapPassphrase(file.wraps, recovery);
    if (!made.ok || file === undefined || key === undefined) {
        throw new Error(made.ok ? "the new vault does not open" : made.refusal);
    }
    await serviceKey.adopt(key);
    key.fill(0);
    await writeVaultFile(path, dir, await serviceKey.merged(file));
};

export const serveOs = async ({ dir, door, runner, idleMs = IDLE_MS, onIdle, overrides = {} }: OsServiceOptions): Promise<Server> => {
    const files = keyringPaths(dir, "linux");
    const log = serviceLog(files.log);
    const serviceKey = new ServiceKey(join(dir, "service-key.json"), dir);
    const asking = new AsyncLocalStorage<Asking>();
    const caller = (): Caller => asking.getStore()?.caller ?? "program";
    const merged = async (file: VaultFile): Promise<VaultFile> => await serviceKey.merged(file);
    const keyring = new Keyring({
        vault: { read: async () => await readVaultFile(files.vault), write: async (file) => await writeVaultFile(files.vault, files.dir, await merged(file)) },
        keys: { read: async () => await loadKeys(files.keys, files.dir), write: async (keys) => await saveKeys(files.keys, files.dir, keys) },
        consent: serialConsent(osConsent({ caller, prompt: async (notice) => (await asking.getStore()?.prompt(notice)) ?? { kind: "unavailable" }, ownKey: async () => await serviceKey.open() })),
        typist: noTypist("Passwords on Intentic OS fills in the browser, and types into no other window yet."),
        backends: new BackendReader(runner),
        fetchKeys: async (sandbox) => await fetchSandboxKeys(sandbox),
        audit: fileAudit(files.audit, files.dir),
        now: Date.now,
        sleep: async (ms) => await sleep(ms),
        version: KEYRING_VERSION,
        helloCredential: "intentic-keyring",
        log,
        standing: fileStanding(join(files.dir, STANDING_FILE), files.dir, secretSeal(async () => await serviceKey.secret()), log),
        caller,
        firstSettings: COMFORT_SETTINGS,
        ...overrides,
    });
    const nobody: ScreenPrompt = () => Promise.resolve({ kind: "unavailable" });
    // Made, and in Comfort open, before the first answer.
    const ready = asking.run({ caller: "screen", prompt: nobody }, async () => {
        await setUpOnce(keyring, serviceKey, files.vault, files.dir);
        const [state, settings] = [await keyring.handle({ op: "state" }), await keyring.handle({ op: "settings" })];
        if (state.ok && "state" in state && state.state.locked && settings.ok && "settings" in settings && isComfort(settings.settings)) {
            await keyring.handle({ op: "unlock", minutes: 60 });
        }
    });
    const takeReturned = returnedTaker(keyring, serviceKey, files.dir, log);
    let open = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const rest = (): void => {
        clearTimeout(idle);
        if (open === 0 && onIdle !== undefined) {
            idle = setTimeout(onIdle, idleMs);
        }
    };
    const serve = async (socket: Socket): Promise<void> => {
        const next = linesOf(socket);
        const word = WordSchema.safeParse(await next());
        const line = await next();
        if (!word.success || line === undefined) {
            socket.destroy();
            return;
        }
        const prompt: ScreenPrompt = async (notice) => {
            socket.write(`?${JSON.stringify(notice)}\n`);
            return answerOf(await next());
        };
        await ready;
        await takeReturned();
        const answer = await asking.run({ caller: word.data, prompt }, async () => await answerRequestLine(keyring, line, log));
        if (!socket.destroyed) {
            await new Promise<void>((resolve) => socket.end(answer, resolve));
        }
    };
    await rm(door, { force: true });
    const server = createServer((socket) => {
        open++;
        clearTimeout(idle);
        void serve(socket)
            .catch((error: unknown) => {
                log(`a request could not be answered: ${errorMessage(error)}`);
                socket.destroy();
            })
            .finally(() => {
                open--;
                rest();
            });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(door, () => {
            server.off("error", reject);
            resolve();
        });
    });
    await chmod(door, 0o600);
    await ready;
    rest();
    return server;
};

/** `service os`: until nobody has asked for a while. The system starts it again at the next request. */
export const runOsService = async (dir: string, door: string, runner: Runner): Promise<never> => {
    await serveOs({ dir, door, runner, onIdle: () => process.exit(0) });
    return await new Promise<never>(() => undefined);
};
