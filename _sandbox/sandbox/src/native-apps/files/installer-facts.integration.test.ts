import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { AppListing } from "@intentic/sandbox-contract/schemas/native-apps";
import { iconPng } from "./icon-png.js";
import { describeInstaller, type InstallerReaders } from "./installer-facts.js";

// What the sheet says of a file before anything runs, over files made here byte by byte: a Windows program with its version
// strings and its icon, one cut short, a page saved as a program, and what Debian's and Windows Installer's own readers say.

let folder: string;
beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "installer-facts-"));
});
afterEach(async () => await rm(folder, { recursive: true, force: true }));

const DISCORD: AppListing = {
    id: "discord",
    name: "Discord",
    summary: "Voice, video and text chat",
    category: "chat",
    mark: { slug: "discord", color: "#5865f2" },
    builds: ["linux", "windows"],
    packages: {},
};

const readers = (over: Partial<InstallerReaders> = {}): InstallerReaders => ({ arch: "amd64", debField: async () => undefined, fileWords: async () => undefined, ...over });

const described = async (name: string, bytes: Buffer, over: Partial<InstallerReaders> = {}, host?: string) => {
    const file = join(folder, "download");
    await writeFile(file, bytes);
    return await describeInstaller({ file, name, host }, [DISCORD], readers(over));
};

const u16 = (...values: number[]): Buffer => Buffer.from(new Uint16Array(values).buffer);
const u32 = (...values: number[]): Buffer => Buffer.from(new Uint32Array(values).buffer);
const padded = (bytes: Buffer): Buffer => Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);

// One block of a version resource: its length, its value's, a zero-ended name, its value, its children.
const versionBlock = (name: string, value: Buffer, valueLength: number, children: readonly Buffer[]): Buffer => {
    const named = padded(Buffer.concat([u16(0, valueLength, 1), Buffer.from(`${name}\0`, "utf16le")]));
    const block = Buffer.concat([named, padded(value), ...children.map(padded)]);
    block.writeUInt16LE(block.length, 0);
    return block;
};
const versionResource = (strings: Readonly<Record<string, string>>): Buffer => {
    const entries = Object.entries(strings).map(([key, text]) => versionBlock(key, Buffer.from(`${text}\0`, "utf16le"), text.length + 1, []));
    const none = Buffer.alloc(0);
    return versionBlock("VS_VERSION_INFO", Buffer.alloc(52), 52, [versionBlock("StringFileInfo", none, 0, [versionBlock("040904b0", none, 0, entries)])]);
};

// A 2 by 2 bitmap of 32 bits a pixel, as an icon keeps one: rows from the bottom up, its height said double.
const RED_ICON = Buffer.concat([u32(40, 2, 4), u16(1, 32), u32(0, 0, 0, 0, 0, 0), ...Array.from({ length: 4 }, () => Buffer.from([0, 0, 255, 255])), Buffer.alloc(8)]);

// A 64-bit program that is headers, one section of resources and nothing to run: each resource in its type's folder, under
// one name and one language.
const program = (resources: readonly (readonly [type: number, data: Buffer])[]): Buffer => {
    const folderBytes = (entries: readonly (readonly [id: number, at: number])[]): Buffer =>
        Buffer.concat([Buffer.alloc(12), u16(0, entries.length), ...entries.map(([id, at]) => u32(id, at))]);
    const FOLDER = 0x8000_0000;
    const root = 16 + resources.length * 8;
    // Per resource: its type's folder, its name's folder (24 bytes each), then where its data is (16 bytes).
    const tree = resources.map((_, index) => root + index * 64);
    const dataFrom = root + resources.length * 64;
    const offsets = resources.map((_, index) => dataFrom + resources.slice(0, index).reduce((sum, [, data]) => sum + padded(data).length, 0));
    const ADDRESS = 0x1000;
    const section = Buffer.concat([
        folderBytes(resources.map(([type], index) => [type, FOLDER + (tree[index] ?? 0)])),
        ...resources.flatMap(([, data], index) => {
            const at = tree[index] ?? 0;
            return [folderBytes([[1, FOLDER + at + 24]]), folderBytes([[1033, at + 48]]), u32(ADDRESS + (offsets[index] ?? 0), data.length, 0, 0)];
        }),
        ...resources.map(([, data]) => padded(data)),
    ]);
    const dos = Buffer.alloc(64);
    dos.write("MZ", "latin1");
    dos.writeUInt32LE(64, 0x3c);
    const head = Buffer.concat([Buffer.from("PE\0\0", "latin1"), u16(0x8664, 1), u32(0, 0, 0), u16(240, 0)]);
    const optional = Buffer.alloc(240);
    optional.writeUInt16LE(0x20b, 0);
    optional.writeUInt32LE(ADDRESS, 112 + 16);
    const table = Buffer.alloc(40);
    table.writeUInt32LE(section.length, 8);
    table.writeUInt32LE(ADDRESS, 12);
    table.writeUInt32LE(section.length, 16);
    table.writeUInt32LE(64 + 24 + 240 + 40, 20);
    return Buffer.concat([dos, head, optional, table, section]);
};

const GROUP = Buffer.concat([u16(0, 1, 1), Buffer.from([2, 2, 0, 0]), u16(1, 32), u32(RED_ICON.length), u16(1)]);

test("a Windows program is what its version strings say, with its own icon, and known to the catalog by either of its names", async () => {
    const strings = { ProductName: "Discord - https://discord.com/", CompanyName: "Discord Inc.", ProductVersion: "1.0.9187" };
    const app = await described("setup (1).exe", program([[3, RED_ICON], [14, GROUP], [16, versionResource(strings)]]));
    expect(app).toMatchObject({ name: "Discord", publisher: "Discord Inc.", version: "1.0.9187", listing: "discord", mark: { slug: "discord", color: "#5865f2" } });
    expect(app.problem).toBeUndefined();
    const png = Buffer.from(app.mark.image?.split(",")[1] ?? "", "base64");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2, 2]);
    // Each row its filter byte, then red and opaque twice.
    const row = [0, 255, 0, 0, 255, 255, 0, 0, 255];
    expect([...inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))]).toEqual([...row, ...row]);
});

test("one that says nothing of itself is called what its file is", async () => {
    expect(await described("Audacity-3.7.1-x64.exe", program([]))).toEqual({ name: "Audacity", mark: { color: expect.stringMatching(/^#[0-9a-f]{6}$/iu) } });
});

test("a page saved as a program is said to be none, and one cut short is read as far as it holds up", async () => {
    expect((await described("DiscordSetup.exe", Buffer.from("<!doctype html><title>404</title>"))).problem).toContain("not a Windows program");
    const whole = program([[14, GROUP], [16, versionResource({ ProductName: "Tool" })]]);
    for (const length of [70, 120, 330, 380, 420, whole.length - 40]) {
        const cut = await described("tool.exe", whole.subarray(0, length));
        expect(typeof cut.name).toBe("string");
    }
});

test("a Debian package is named by the catalog where it knows it, and one for other processors says so", async () => {
    const fields = (values: Readonly<Record<string, string>>): Partial<InstallerReaders> => ({ debField: async (_file, field) => values[field] });
    const discord = { Package: "discord", Version: "0.0.80", Maintainer: "Discord Maintainer Team <x@discordapp.com>", Architecture: "amd64" };
    expect(await described("discord-0.0.80.deb", Buffer.from("!<arch>"), fields(discord))).toMatchObject({
        name: "Discord",
        publisher: "Discord Maintainer Team",
        version: "0.0.80",
        listing: "discord",
    });
    const arm = await described("tool.deb", Buffer.from("!<arch>"), fields({ ...discord, Package: "tool", Architecture: "arm64" }));
    expect(arm).toMatchObject({ name: "tool", problem: "It is made for ARM processors, and this sandbox runs on Intel and AMD." });
    expect(await described("tool_1.2.deb", Buffer.from("<html>"))).toMatchObject({ name: "tool", problem: expect.stringContaining("not a Debian package") });
});

test("a Windows Installer package is what its summary says", async () => {
    const words = "Composite Document File V2 Document, Little Endian, Os: Windows, Title: Installation Database, Subject: Discord, Author: Discord, Inc., Keywords: Installer";
    expect(await described("d.msi", Buffer.from([0xd0, 0xcf]), { fileWords: async () => words })).toMatchObject({ name: "Discord", publisher: "Discord, Inc.", listing: "discord" });
    expect((await described("d.msi", Buffer.from("x"), { fileWords: async () => "HTML document, ASCII text" })).problem).toContain("not a Windows installer");
    // Without `file` here nothing is claimed of it.
    expect((await described("Tool-2.msi", Buffer.from("x"))).problem).toBeUndefined();
});

test("an AppImage is a Linux program for these processors", async () => {
    const elf = (machine: number): Buffer => {
        const head = Buffer.alloc(64);
        head.write("\u007fELF", "latin1");
        head.writeUInt16LE(machine, 18);
        return head;
    };
    expect((await described("Obsidian-1.8.4.AppImage", elf(0x3e))).problem).toBeUndefined();
    expect((await described("Obsidian-1.8.4.AppImage", elf(0xb7))).problem).toContain("made for ARM");
    expect(await described("Obsidian-1.8.4.AppImage", Buffer.from("<html>"))).toMatchObject({ name: "Obsidian", problem: expect.stringContaining("not an AppImage") });
});

test("an icon kept in a way nothing here reads is no picture", () => {
    expect(iconPng(Buffer.alloc(10))).toBeUndefined();
    const odd = Buffer.from(RED_ICON);
    odd.writeInt32LE(-4, 8);
    expect(iconPng(odd)).toBeUndefined();
});

test("a script that names nothing goes by the site it is from", async () => {
    const script = Buffer.from("#!/bin/sh\n");
    expect((await described("install.sh", script, {}, "www.potter.test")).name).toBe("potter.test");
    expect((await described("install-kiln.sh", script, {}, "potter.test")).name).toBe("kiln");
    expect((await described("install.sh", script)).name).toBe("install");
});
