import type { SandboxSummary, SecondHost } from "@intentic/api-contract";
import { demoState } from "../states";

// THE COMPUTER THAT TAKES A SANDBOX OVER, and what the platform told of one that went silent (`?second=`, states.ts): the
// facts a real platform keeps on the rows, for the Overview's row, the recovery panel and the card of another sandbox lost.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const state = demoState(`second`);

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const SECOND_HOST = `build-box`;
export const namedSecond = (host: string = SECOND_HOST): SecondHost => ({ host, os: `linux`, heardAt: ago(20_000), here: true, backupAt: ago(7 * HOUR_MS) });

const silence = (name: string, from: string): NonNullable<SandboxSummary[`silence`]> => ({
    since: ago(12 * MINUTE_MS),
    toldAt: ago(7 * MINUTE_MS),
    tag: `silence-demo-${name}`,
    title: `"${name}" cannot be reached`,
    body: `Nothing has reached it for 5 minutes. Its computer, ${from}, is not answering either. ${SECOND_HOST} can take over.`,
});

/** What the platform keeps of the sandbox serving the page: a computer can be named for it unless its reader is a guest. */
export const secondOf = (row: SandboxSummary): Partial<SandboxSummary> => {
    if (row.tier !== `owner` || row.hosted !== null) {
        return {};
    }
    switch (state) {
        case `named`:
            return { secondHost: namedSecond() };
        case `unreadable`:
            return { secondHost: { ...namedSecond(), backupAt: undefined, problem: `There is no backup at /srv/backups here.` } };
        case `lost`:
            return { secondHost: namedSecond(), silence: silence(row.name, `ada-pc`) };
        case `taking`:
            return { secondHost: { ...namedSecond(), takingSince: ago(MINUTE_MS) }, silence: silence(row.name, `ada-pc`) };
        case `taken`:
            return { secondHost: null, takenOver: { from: `ada-pc`, host: SECOND_HOST, at: ago(HOUR_MS), backupAt: ago(8 * HOUR_MS) } };
        default:
            return { secondHost: null };
    }
};

/** And of another sandbox of the account's, on a computer of its own. */
export const secondElsewhere = (row: SandboxSummary): Partial<SandboxSummary> =>
    state === `elsewhere` ? { secondHost: namedSecond(), silence: silence(row.name, `ada-laptop`) } : {};
