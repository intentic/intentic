import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import type { LocalOffice } from "@intentic/ext-onlyoffice/local-office";
import type { HostAgents } from "@intentic/host-agents";
import { type Hello, HelloSchema, type SystemEvent, SystemEventSchema } from "@intentic/sandbox-contract/events/system-events";
import { unstubbed } from "@intentic/testing";
import { requires } from "@intentic/testing/requires";
import type { RgRunner } from "@intentic/text-search";
import { Archives } from "./archives/archives.js";
import { DerivedTexts } from "./derived.js";
import type { Grants } from "./grants.js";
import { ripgrepWith, searchToolsIn } from "./ripgrep.js";
import { createLocalFilesServer, type LocalFilesServer, type ServerDeps } from "./server.js";
import type { Ask as AppAsk } from "./tree-verbs.js";
import { Watches } from "./watch.js";

// The HTTP face stood up the way cli.ts stands it up, for suites that drive it as the editor does, and the documents
// its quick look reads, built in code so a fixture's content reads in a diff.

export const PORT = 47001;
export const APP = `tauri://localhost`;

// Office routes are the extension's own (onlyoffice/src/server/local-office.ts); all a suite here reaches of it is the
// release of a window's editor when its grant goes.
const office = unstubbed<LocalOffice>(`office`, { release: async () => undefined });

// An app that answers no ask: a suite that deletes stands up its own.
const NO_APP: AppAsk = async () => {
    throw new Error(`no app answers asks in this suite`);
};

export interface LocalServerOverrides {
    readonly writeCap?: ServerDeps[`writeCap`];
    // What the app answers when asked to move something to the trash.
    readonly ask?: AppAsk;
    // Where documents' text is kept; a suite that renders one names its own temp dir.
    readonly derived?: DerivedTexts;
    // Where archives are unpacked, likewise.
    readonly archives?: Archives;
    // The agents of this computer, for a suite about which windows are served them.
    readonly agents?: HostAgents;
    // What searches the folder; without it, the folder is read here.
    readonly rg?: RgRunner;
}

export const localServer = (grants: Grants, overrides: LocalServerOverrides = {}): LocalFilesServer =>
    createLocalFilesServer({
        grants,
        office,
        context: {
            watches: new Watches(() => undefined),
            build: `test`,
            startedAt: 0,
            ask: overrides.ask ?? NO_APP,
            derived: overrides.derived ?? new DerivedTexts({ dir: join(tmpdir(), `local-files-derived-unused`), log: () => undefined }),
            archives: overrides.archives ?? new Archives({ dir: join(tmpdir(), `local-files-archives-unused`), log: () => undefined }),
            agents: overrides.agents,
            rg: overrides.rg,
        },
        origins: new Set([APP]),
        log: () => undefined,
        writeCap: overrides.writeCap,
    });

export interface Ask extends RequestInit {
    readonly token?: string;
    readonly host?: string;
    readonly origin?: string;
}

// A request as a window's editor sends it: to this port, with the window's bearer and page origin when given.
export const askerOf =
    (server: LocalFilesServer) =>
    (path: string, init: Ask = {}): Promise<Response> => {
        const headers = new Headers(init.headers);
        headers.set(`host`, init.host ?? `127.0.0.1:${PORT}`);
        if (init.token !== undefined) {
            headers.set(`authorization`, `Bearer ${init.token}`);
        }
        if (init.origin !== undefined) {
            headers.set(`origin`, init.origin);
        }
        return server.fetch(new Request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers }), PORT);
    };

// An event stream's frames as they arrive, heartbeats passed over; done with the caller's loop, the stream is let go.
export async function* framesOf(response: Response): AsyncGenerator<SystemEvent> {
    if (response.body === null) {
        throw new Error(`the event stream answered without a body`);
    }
    let text = ``;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
        text += decoder.decode(chunk, { stream: true });
        for (let end = text.indexOf(`\n\n`); end !== -1; end = text.indexOf(`\n\n`)) {
            const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
            text = text.slice(end + 2);
            const frame = data === undefined ? undefined : SystemEventSchema.parse(JSON.parse(data));
            if (frame !== undefined && frame.kind !== `heartbeat`) {
                yield frame;
            }
        }
    }
}

// The hello a window's event stream opens with.
export const helloOf = async (ask: ReturnType<typeof askerOf>, token: string): Promise<Hello> => {
    for await (const frame of framesOf(await ask(`/events`, { token }))) {
        return HelloSchema.parse(frame);
    }
    throw new Error(`the event stream ended before its hello`);
};

// What searches a folder: the rg on this machine's PATH, and none, where the folder is read here. The two must answer alike.
export const searchEngines = (): { readonly engine: string; readonly rg: RgRunner | undefined }[] => {
    const tools = searchToolsIn(undefined);
    const ripgrep = requires(tools.native !== undefined, `ripgrep (rg) on PATH`).runs ? [{ engine: `ripgrep`, rg: ripgrepWith(tools) }] : [];
    return [...ripgrep, { engine: `read here`, rg: undefined }];
};

// A zip of `files`, stored unless `deflated`: every reader takes one, and it needs nothing but a checksum.
export const zipOf = (files: Readonly<Record<string, string>>, { deflated = false }: { readonly deflated?: boolean } = {}): Uint8Array => {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const path = Buffer.from(name, `utf8`);
        const whole = Buffer.from(text, `utf8`);
        const data = deflated ? deflateRawSync(whole) : whole;
        const crc = crc32(whole);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04_03_4b_50, 0);
        local.writeUInt16LE(20, 4);
        // UTF-8 names.
        local.writeUInt16LE(0x08_00, 6);
        local.writeUInt16LE(deflated ? 8 : 0, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(whole.length, 22);
        local.writeUInt16LE(path.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02_01_4b_50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x08_00, 8);
        central.writeUInt16LE(deflated ? 8 : 0, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(whole.length, 24);
        central.writeUInt16LE(path.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, path, data);
        centrals.push(central, path);
        offset += local.length + path.length + data.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06_05_4b_50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, directory, end]));
};

const xml = (text: string): string => text.replaceAll(`&`, `&amp;`).replaceAll(`<`, `&lt;`).replaceAll(`>`, `&gt;`);

const PACKAGE_RELS = (target: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/></Relationships>`;

const CONTENT_TYPES = (overrides: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;

// A Word document with one heading and a paragraph per entry.
export const docxOf = (heading: string, paragraphs: readonly string[]): Uint8Array =>
    zipOf({
        "[Content_Types].xml": CONTENT_TYPES(
            `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
        ),
        "_rels/.rels": PACKAGE_RELS(`word/document.xml`),
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${xml(heading)}</w:t></w:r></w:p>${paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`).join(``)}</w:body></w:document>`,
    });
