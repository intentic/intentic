import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import * as childProcessOriginal from "node:child_process";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

// The installs that download a file themselves, tar recorded and never run.

const calls: { readonly file: string; readonly args: readonly string[] }[] = [];

// Defines `promisify.custom` like the real execFile, so the install's promisified call is the one recorded.
jest.doMock("node:child_process", async () => {
    const execFile = (file: string, args: readonly string[], done: (error: Error | null, stdout: string, stderr: string) => void): void => {
        calls.push({ file, args });
        done(null, "", "");
    };
    return {
        ...childProcessOriginal,
        execFile: Object.assign(execFile, {
            [promisify.custom]: async (file: string, args: readonly string[]) => {
                calls.push({ file, args });
                return { stdout: "", stderr: "" };
            },
        }),
    };
});

const { installEngine } = await import("./engine-install.js");
const { grokArch, releaseArch } = await import("./engine-descriptors.js");
const { forgetUpstream } = await import("./engine-channel.js");
const { engineDir, installedVersions, readEngineState } = await import("./engine-store.js");

let prefix = "";

beforeEach(async () => {
    prefix = await mkdtemp(join(tmpdir(), "engine-install-"));
    calls.length = 0;
});

afterEach(async () => {
    unstubAllGlobals();
    await rm(prefix, { recursive: true, force: true });
});

// A translator release recorded in engines.json is installed only as the bytes whose sha256 was recorded beside it.
// Nothing here is really an archive, so a download that passes the check ends at tar (mocked) finding no binary; one
// that fails it must never reach tar at all.
const ASSET = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const OTHER = sha256(new Uint8Array([0x00]));
const assetOf = (version: string): string => `CLIProxyAPI_${version}_linux_${releaseArch()}.tar.gz`;
// Where an install that passed the check stops here: tar is mocked, so nothing is unpacked for it to find.
const unpackedNothing = (version: string) => ({ ok: false as const, version, reason: `${assetOf(version)} contains no cli-proxy-api`, quarantined: false });

// The install as the store runs it: the hash comes from the blessed list, and only for the version that list blesses.
describe("installing a release engine against the blessed list", () => {
    const LIST = "https://example.test/engines.json";
    const serve = (recorded: Record<string, string>, answer: (range?: string) => Response = () => new Response(ASSET)): string[] => {
        const asked: string[] = [];
        stubGlobal("fetch", async (url: string, init?: { headers?: Record<string, string> }) => {
            asked.push(url);
            const entry = { blessed: "8.1.3", sha256: recorded };
            return url === LIST ? Response.json({ engines: { "translator-v8-api": entry, "grok-build": entry } }) : answer(init?.headers?.["range"]);
        });
        return asked;
    };

    beforeEach(() => {
        process.env["INTENTIC_ENGINES_DIR"] = prefix;
        process.env["INTENTIC_ENGINES_LIST_URL"] = LIST;
        forgetUpstream();
    });

    afterEach(() => {
        delete process.env["INTENTIC_ENGINES_DIR"];
        delete process.env["INTENTIC_ENGINES_LIST_URL"];
        forgetUpstream();
    });

    test("a blessed version whose download is not the recorded build fails like a failed download, leaving nothing behind", async () => {
        serve({ [releaseArch()]: OTHER });
        expect(await installEngine("translator", "8.1.3")).toEqual({ ok: false, version: "8.1.3", reason: expect.stringContaining("refused, and the current copy keeps serving"), quarantined: false });
        // It never reached tar.
        expect(calls).toEqual([]);
        expect(await installedVersions("translator")).toEqual([]);
        expect(await readdir(join(engineDir("translator"), ".staging"))).toEqual([]);
        expect(await readEngineState("translator")).toEqual({ quarantined: [] });
    });

    test("a download that broke off is gone on from by the version's next install, and dropped for another version's", async () => {
        const staging = join(engineDir("translator"), ".staging");
        await mkdir(staging, { recursive: true });
        await writeFile(join(staging, "translator-8.1.3.part"), ASSET.slice(0, 2));
        await writeFile(join(staging, "translator-8.1.2.part"), "half of a version nobody asks for now");
        const ranges: (string | undefined)[] = [];
        serve({ [releaseArch()]: sha256(ASSET) }, (range) => {
            ranges.push(range);
            return new Response(ASSET.slice(2), { status: 206 });
        });
        expect(await installEngine("translator", "8.1.3")).toEqual(unpackedNothing("8.1.3"));
        expect(ranges).toEqual(["bytes=2-"]);
        expect(await readdir(staging)).toEqual([]);
    });

    // One gzipped binary at a URL of its own, for this machine's architecture, and no checksum from xAI: an altered build
    // used to be installed and run.
    test("a Grok Build download unlike its recorded hash is refused, one that matches is unpacked as an executable", async () => {
        serve({ [grokArch()]: OTHER });
        expect(await installEngine("grok-build", "8.1.3")).toMatchObject({ ok: false, quarantined: false, reason: expect.stringContaining("does not match the sha256 recorded") });
        const packed = gzipSync("#!/bin/sh\necho grok 8.1.3\n");
        forgetUpstream();
        const asked = serve({ [grokArch()]: createHash("sha256").update(packed).digest("hex") }, () => new Response(packed));
        expect(await installEngine("grok-build", "8.1.3")).toEqual({ ok: true, version: "8.1.3", reused: false });
        expect(asked).toContain(`https://x.ai/cli/grok-8.1.3-linux-${grokArch()}.gz`);
        const binary = join(engineDir("grok-build"), "versions", "8.1.3", "grok");
        expect(await readFile(binary, "utf8")).toBe("#!/bin/sh\necho grok 8.1.3\n");
        expect((await stat(binary)).mode & 0o777).toBe(0o755);
    });

    test("a blessed version is checked against this machine's build's hash, not another architecture's", async () => {
        const asked = serve({ [releaseArch()]: sha256(ASSET), elsewhere: OTHER });
        expect(await installEngine("translator", "8.1.3")).toEqual(unpackedNothing("8.1.3"));
        // Never as the archive's recorded owners: the daemon runs as root, and only a root test run could see it happen.
        expect(calls).toEqual([{ file: "tar", args: expect.arrayContaining(["--no-same-owner"]) }]);
        expect(asked).toEqual([LIST, `https://github.com/router-for-me/CLIProxyAPI/releases/download/v8.1.3/${assetOf("8.1.3")}`]);
    });

    // A `latest` or `pinned` channel can name a version the list does not bless; the hash beside 8.1.3 is not its hash.
    test("a version the list does not bless is installed unchecked rather than against another version's hash", async () => {
        serve({ [releaseArch()]: OTHER });
        expect(await installEngine("translator", "8.1.2")).toEqual(unpackedNothing("8.1.2"));
        expect(calls.map((call) => call.file)).toEqual(["tar"]);
    });
});
