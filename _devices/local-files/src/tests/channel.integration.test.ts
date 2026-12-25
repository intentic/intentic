import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OfficePrefetch } from "@intentic/ext-onlyoffice/local-office";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Archives } from "../archives/archives.js";
import { type Channel, controlChannel } from "../channel.js";
import type { AnswerMessage, ControlEvent } from "../control.js";
import { type Grant, Grants } from "../grants.js";
import { zipOf } from "../testing.js";

// The app's lines, played by the test, against a real folder: what each one does and what this process says back.

const TOKEN = `a`.repeat(64);

let dir: string;
let said: ControlEvent[];
let logged: string[];
let answered: AnswerMessage[];
let forgotten: Grant[];
let prefetched: OfficePrefetch;
// What the sandboxes the app's browser is paired with were told, in order.
let linked: unknown[];
let grants: Grants;
// How far the grants' own clock, which a request's check for an end reads, runs ahead of the real one.
let ahead: number;
let archives: Archives;
let write: (line: string) => void;
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), `local-files-channel-`)));
    said = [];
    logged = [];
    answered = [];
    forgotten = [];
    prefetched = { state: `ready` };
    linked = [];
    ahead = 0;
    grants = new Grants(() => Date.now() + ahead);
    archives = new Archives({ dir: join(dir, `cache`), log: (line) => logged.push(line) });
    const channel: Channel = {
        grants,
        server: {
            forget: async (grant) => {
                forgotten.push(grant);
            },
        },
        archives,
        office: { prefetch: async () => prefetched },
        asks: {
            answer: (message) => {
                answered.push(message);
                return true;
            },
        },
        sandboxes: {
            follow: (sandboxes) => {
                linked.push([`follow`, sandboxes]);
            },
            pair: async (offer) => {
                linked.push([`pair`, offer.url, offer.token, offer.name]);
            },
            changed: () => {
                linked.push([`changed`]);
            },
        },
        say: (event) => said.push(event),
        log: (line) => logged.push(line),
    };
    write = controlChannel(channel);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// What was said once `count` lines have been: an asynchronous line says nothing until its work is done.
const saidWhen = async (count: number): Promise<readonly ControlEvent[]> => {
    await waitFor(() => expect(said.length).toBeGreaterThanOrEqual(count), SETTLES);
    return said;
};

describe(`the control channel`, () => {
    // The answer carries an `error` field of its own, which must not read as a line that failed to parse.
    it(`hands the app's answer to the ask it ends, its reason included`, () => {
        write(`{"op":"answer","id":"a1","ok":false,"error":"The Trash said no."}`);
        expect(answered).toEqual([{ op: `answer`, id: `a1`, ok: false, error: `The Trash said no.` }]);
        expect(logged).toEqual([]);
    });

    it(`logs a line that is no message, and changes nothing`, () => {
        write(`{"op":"serve-everything"}`);
        write(`   `);
        expect(logged).toEqual([expect.stringMatching(/^ignored a control line: /)]);
        expect(said).toEqual([]);
    });

    it(`says where the office download ended`, async () => {
        prefetched = { state: `failed`, error: `The editor could not be downloaded: offline.` };
        write(`{"op":"prefetch-office"}`);
        expect(await saidWhen(1)).toEqual([{ event: `office`, state: `failed`, error: `The editor could not be downloaded: offline.` }]);
    });

    it(`hands the browser's pairings on: the whole list, a code to redeem, and that something changed`, () => {
        write(`{"op":"browser-sandboxes","sandboxes":[{"url":"https://s1.example.dev","token":"ixb1_a","name":"Work"}]}`);
        write(`{"op":"browser-pair","url":"https://s2.example.dev","token":"code"}`);
        write(`{"op":"browser-changed"}`);
        expect(linked).toEqual([
            [`follow`, [{ url: `https://s1.example.dev`, token: `ixb1_a`, name: `Work` }]],
            [`pair`, `https://s2.example.dev`, `code`, undefined],
            [`changed`],
        ]);
    });

    // A log is read by more people than the file the token is kept in.
    it(`never logs the token of a pairing it could not read`, () => {
        write(`{"op":"browser-pair","url":"nowhere","token":"ixb1_secret"}`);
        write(`{"op":"browser-sandboxes","sandboxes":[{"url":"https://s1.example.dev","token":"ixb1_secret"`);
        expect(logged).toHaveLength(2);
        expect(logged.join(`\n`)).not.toContain(`ixb1_secret`);
        expect(linked).toEqual([]);
    });

    it(`serves a grant until it is revoked, and refuses a path that is not there`, async () => {
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: dir, kind: `folder` }));
        expect(await saidWhen(1)).toEqual([{ event: `granted`, token: TOKEN, root: dir, name: expect.any(String) }]);
        write(JSON.stringify({ op: `revoke`, token: TOKEN }));
        expect([said.at(-1), grants.byToken(TOKEN), forgotten.map((grant) => grant.token)]).toEqual([
            { event: `revoked`, token: TOKEN },
            undefined,
            [TOKEN],
        ]);
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: join(dir, `gone`), kind: `folder` }));
        expect((await saidWhen(3)).at(-1)).toEqual({ event: `refused`, token: TOKEN, error: `${join(dir, `gone`)} is not there`, reason: `gone` });
    });

    // Let go at its end as a revoked grant is, and the app told so.
    it(`lets a grant go at its end`, async () => {
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: dir, kind: `folder`, expiresInMs: 20 }));
        expect((await saidWhen(2)).map((event) => event.event)).toEqual([`granted`, `revoked`]);
        expect([grants.byToken(TOKEN), forgotten.map((grant) => grant.token)]).toEqual([undefined, [TOKEN]]);
    });

    // A request can notice the end before the timer does: what the grant held is let go all the same.
    it(`lets a grant go the same way when a request finds it ended`, async () => {
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: dir, kind: `folder`, expiresInMs: 60_000 }));
        await saidWhen(1);
        ahead = 60_000;
        expect(grants.byToken(TOKEN)).toBeUndefined();
        expect([said.at(-1), forgotten.map((grant) => grant.token)]).toEqual([{ event: `revoked`, token: TOKEN }, [TOKEN]]);
    });

    // The app re-points a window by granting its token again: the old grant's editor goes, and its end, when it comes,
    // takes nothing with it.
    it(`lets go of what a replaced grant held, and keeps the replacement past the old one's end`, async () => {
        const other = join(dir, `other`);
        mkdirSync(other);
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: dir, kind: `folder`, expiresInMs: 60_000 }));
        await saidWhen(1);
        write(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: other, kind: `folder` }));
        await saidWhen(2);
        ahead = 60_000;
        expect([grants.byToken(TOKEN)?.root, forgotten.map((grant) => grant.root)]).toEqual([other, [dir]]);
        expect(said.map((event) => event.event)).toEqual([`granted`, `granted`]);
    });

    // The app waits on an answer to every grant, and a rejection nobody hears ends this whole process.
    it(`refuses an archive it has nowhere to unpack, and opens it once it has`, async () => {
        const zip = join(dir, `a.zip`);
        writeFileSync(zip, zipOf({ "a.txt": `x` }));
        writeFileSync(join(dir, `cache`), `a file where the folder goes`);
        const line = JSON.stringify({ op: `grant`, token: TOKEN, id: `t1`, path: zip, kind: `file`, readOnly: true, unpack: true });
        write(line);
        expect((await saidWhen(1)).map((event) => event.event)).toEqual([`refused`]);
        rmSync(join(dir, `cache`));
        write(line);
        expect((await saidWhen(2)).at(-1)).toMatchObject({ event: `granted`, name: `a.zip` });
    });

    // Unpacking takes a while, and the tab can be closed by then.
    it(`gives an archive's folder to no window that was closed while it was unpacked, and keeps no copy`, async () => {
        const zip = join(dir, `a.zip`);
        writeFileSync(zip, zipOf({ "a.txt": `x` }));
        const line = { op: `grant`, token: TOKEN, id: `t1`, path: zip, kind: `file`, readOnly: true, unpack: true };
        write(JSON.stringify(line));
        write(JSON.stringify({ op: `revoke`, token: TOKEN }));
        // Joins the unpacking under way, so what is waited for below is the copy being taken away again.
        await archives.folderOf(zip);
        await waitFor(() => expect(readdirSync(join(dir, `cache`))).toEqual([]), SETTLES);
        expect([said.map((event) => event.event), grants.all()]).toEqual([[`revoked`], []]);
        write(JSON.stringify(line));
        expect((await saidWhen(2)).at(-1)).toMatchObject({ event: `granted`, name: `a.zip` });
        expect(readdirSync(join(dir, `cache`))).toHaveLength(1);
    });
});
