import type { DownloadedFile, DownloadOrigin, SendJob, SendSource, SendStart } from "@intentic/sandbox-contract/schemas/sends";
import { refuse } from "@intentic/contract-serve";
import { workspaceEntries } from "../../fixture/workspace";
import { deskEdition, freshEdition } from "../../mode";
import { demoState } from "../../states";
import { DEMO_DAEMON_ORIGIN, json } from "../../transport";
import { rowAt } from "../../world/sandboxRegistry";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { computerFile } from "../machine/files/computerFiles.handler";
import { INVOICE_PDF } from "../s2s/s2sFiles";
import { fileBytes, receivedFiles, sendFiles } from "../s2s/s2sThreads";
import { bytesOf } from "../workspace/bytes";
import { pushPaths } from "../workspace/workspaceBroadcast";
import { arrivedIn, land } from "./arrivals";
import { filingDoors } from "./filing";

// SENDING FILES ELSEWHERE AND WHAT ARRIVED (contracts/{sends,downloads}.contract.ts), for "Send to…" and the Downloads
// list. A send takes a few seconds whatever its size, then the files are where it said: in `downloads/`, or in the
// contact's thread. The list is what arrived, wherever it is now (arrivals.ts), what is still arriving, and the files
// contacts sent.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STARTED = Date.now();
const MB = 1024 * 1024;

// The browser's own, still on its way for a minute after the page loads.
const ARRIVING_MS = 60_000;
const ARRIVING = { id: `dl-orders`, name: `orders-2026-q3.parquet`, size: 48 * MB, host: `data.acme-shop.test` };
// The files of a filing state (filing.ts) stand alone.
const seeded = !deskEdition && !freshEdition && demoState(`downloads`) === undefined && demoState(`installs`) === undefined;
const cleared = new Set<string>();
if (seeded) {
    const origin = DEMO_DAEMON_ORIGIN;
    land(`Invoice INV-2041.pdf`, INVOICE_PDF, { at: STARTED - 12 * MINUTE, origin, from: { kind: `web`, host: `billing.stripe.com` } });
    land(`supplier-prices-2027.xlsx`, 84_112, { at: STARTED - 3 * HOUR, origin, from: { kind: `computer`, name: `ada-laptop` } });
    land(`acme-logo-pack.zip`, 9_800_000, { at: STARTED - 26 * HOUR, origin, from: { kind: `sandbox`, name: `research-desk` } });
    const ticking = setInterval(() => {
        if (Date.now() - STARTED >= ARRIVING_MS) {
            clearInterval(ticking);
            if (!cleared.has(ARRIVING.id)) {
                pushPaths([land(ARRIVING.name, ARRIVING.size, { at: Date.now(), origin, from: { kind: `web`, host: ARRIVING.host } })]);
            }
        }
        pushRuntime(`downloads`);
    }, 2_000);
}

const arriving = (): DownloadedFile[] => {
    const gone = Date.now() - STARTED;
    const stopped: DownloadedFile = {
        id: `dl-press`,
        name: `press-photos.zip`,
        at: STARTED - 40 * MINUTE,
        state: `failed`,
        size: 212 * MB,
        from: { kind: `web`, host: `acme-shop.test` },
    };
    const coming: DownloadedFile = {
        id: ARRIVING.id,
        name: ARRIVING.name,
        at: STARTED,
        state: `arriving`,
        size: ARRIVING.size,
        received: Math.round((ARRIVING.size * gone) / ARRIVING_MS),
        from: { kind: `web`, host: ARRIVING.host },
    };
    return seeded ? [...(gone < ARRIVING_MS ? [coming] : []), stopped].filter(({ id }) => !cleared.has(id)) : [];
};

const fromContacts = (): DownloadedFile[] =>
    seeded
        ? receivedFiles().map(({ message, name, size, at, contact }) => ({
              id: `${message}/${name}`,
              name,
              at,
              state: `here`,
              size,
              message,
              from: { kind: `contact`, ...contact },
          }))
        : [];

export const downloadsDoors = {
    list: (_input, { url }) => ({
        files: [...(url.origin === DEMO_DAEMON_ORIGIN ? [...arriving(), ...fromContacts()] : []), ...arrivedIn(url.origin)].toSorted(
            (a, b) => b.at - a.at,
        ),
    }),
    stop: ({ id }) => {
        cleared.add(id);
        pushRuntime(`downloads`);
        return { ok: true };
    },
    ...filingDoors,
} satisfies Doors<`downloads`>;

/* THE SENDS */

const TAKES_MS = 4_000;
const STEPS = 8;
const jobs = new Map<string, SendJob>();
const uploads = new Map<string, Uint8Array<ArrayBuffer>>();

const lastPart = (path: string): string => path.replace(/\/+$/u, ``).replace(/^.*[/\\]/u, ``);
interface Carried {
    readonly name: string;
    readonly bytes: Uint8Array<ArrayBuffer> | number;
}
const read = async (source: SendSource): Promise<Carried> => {
    switch (source.kind) {
        case `workspace`: {
            const [only = ``, ...more] = source.paths;
            const under = [...workspaceEntries()].filter(([path]) => source.paths.some((asked) => path === asked || path.startsWith(`${asked}/`)));
            if (more.length === 0 && workspaceEntries().has(only)) {
                return { name: lastPart(only), bytes: bytesOf(only) ?? 0 };
            }
            return {
                name: `${more.length === 0 ? lastPart(only) : `files`}.zip`,
                bytes: under.reduce((sum, [, entry]) => sum + (typeof entry === `number` ? entry : entry.length), 0),
            };
        }
        case `message`:
            return { name: source.name, bytes: await fileBytes(source.message, source.name) };
        case `upload`:
            return { name: source.name, bytes: uploads.get(source.upload) ?? refuse(`That file is not here any more: pick it again.`, 410) };
        default:
            return computerFile(source.computer, source.path);
    }
};
const sizeOf = ({ bytes }: Carried): number => (typeof bytes === `number` ? bytes : bytes.length);

const comesFrom = (source: SendSource, origin: string): DownloadOrigin =>
    source.kind === `computer` ? { kind: `computer`, name: source.computer } : { kind: `sandbox`, name: rowAt(origin)?.name ?? `acme-shop` };

const change = (id: string, to: Partial<SendJob>): void => {
    const job = jobs.get(id);
    if (job?.state === `sending`) {
        jobs.set(id, { ...job, ...to });
        pushRuntime(`downloads`);
    }
};

const finish = (id: string, { sources, to }: SendStart, files: readonly Carried[], origin: string): void => {
    if (jobs.get(id)?.state !== `sending`) {
        return;
    }
    const over = { state: `sent`, sentBytes: files.reduce((sum, file) => sum + sizeOf(file), 0), endedAt: Date.now() } as const;
    if (to.kind === `contact`) {
        const sent = sendFiles(
            to,
            files.map(({ name, bytes }) => ({ name, bytes: typeof bytes === `number` ? new Uint8Array(bytes) : bytes })),
        );
        change(
            id,
            sent.state === `queued`
                ? { ...over, message: { id: sent.id, thread: sent.thread } }
                : { state: `failed`, endedAt: Date.now(), error: sent.reason },
        );
        return;
    }
    const target = to.kind === `here` ? origin : new URL(to.url).origin;
    const paths = files.map(({ name, bytes }, at) => {
        const source = sources[at];
        return land(name, bytes, { at: Date.now(), origin: target, ...(source === undefined ? {} : { from: comesFrom(source, origin) }) });
    });
    pushPaths(paths);
    change(id, { ...over, paths });
};

export const sendsDoors = {
    list: () => ({ sends: [...jobs.values()] }),
    start: async (asked, { url }) => {
        const files = await Promise.all(asked.sources.map(read));
        const totalBytes = files.reduce((sum, file) => sum + sizeOf(file), 0);
        const job: SendJob = {
            id: crypto.randomUUID(),
            state: `sending`,
            names: files.map(({ name }) => name),
            sentBytes: 0,
            totalBytes,
            startedAt: Date.now(),
        };
        jobs.set(job.id, job);
        for (let step = 1; step < STEPS; step += 1) {
            setTimeout(() => change(job.id, { sentBytes: Math.round((totalBytes * step) / STEPS) }), (TAKES_MS * step) / STEPS);
        }
        setTimeout(() => finish(job.id, asked, files, url.origin), TAKES_MS);
        return job;
    },
    stop: ({ id }) => {
        change(id, { state: `stopped`, endedAt: Date.now() });
        return { ok: true };
    },
} satisfies Doors<`sends`>;

// A file picked on the computer, put here for one send: whole in memory, a part behind the last.
export const sendsRaw = {
    "POST /sends/upload": async ({ url, request }: { readonly url: URL; readonly request: Request }) => {
        const id = url.searchParams.get(`upload`) ?? ``;
        const before = (uploads.get(id) ?? new Uint8Array()).subarray(0, Number(url.searchParams.get(`offset`) ?? 0));
        const part = new Uint8Array(await request.arrayBuffer());
        const whole = new Uint8Array(before.length + part.length);
        whole.set(before);
        whole.set(part, before.length);
        uploads.set(id, whole);
        return json({ held: whole.length });
    },
};
