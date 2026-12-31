/* WHAT A WINDOWS PROGRAM SAYS OF ITSELF (2026-12-31): which processor it is for, the names in its version resource and its
   icon, as Explorer shows them, read off the file without running or unpacking it. Read by ranges: an installer is often
   hundreds of megabytes, sometimes kept in its resources, of which these are a few kilobytes. The file is somebody
   else's, so every offset and count in it is checked against a limit before it is followed, and one that does not hold up
   reads as saying nothing. */

/** Bytes of the file from `at`; shorter where the file ends, never longer than asked. */
export type ReadRange = (at: number, length: number) => Promise<Buffer>;

export interface ProgramFacts {
    /** The processor it runs on as its header says; undefined for one none of ours is. */
    readonly machine: "x86" | "x64" | "arm64" | undefined;
    /** Its version resource's strings: `ProductName`, `CompanyName`, `FileDescription`, `ProductVersion`, `FileVersion`. */
    readonly strings: ReadonlyMap<string, string>;
    /** Its icon at the size nearest `ICON_WANTED`, as an icon file holds one: a PNG, or a bitmap without its file header. */
    readonly icon: Buffer | undefined;
}

const MACHINES: ReadonlyMap<number, ProgramFacts["machine"]> = new Map([
    [0x014c, "x86"],
    [0x8664, "x64"],
    [0xaa64, "arm64"],
]);

const RESOURCE = { icon: 3, iconGroup: 14, version: 16 } as const;
const MAX_ENTRIES = 512;
const MAX_VERSION_BYTES = 64 * 1024;
const MAX_ICON_BYTES = 512 * 1024;
// Drawn at 40 to 48 points, so twice that on a sharp screen.
const ICON_WANTED = 96;

interface Section {
    readonly address: number;
    readonly size: number;
    readonly offset: number;
}

const inSection = (sections: readonly Section[], address: number): number | undefined => {
    const section = sections.find((one) => address >= one.address && address < one.address + one.size);
    return section === undefined ? undefined : section.offset + (address - section.address);
};

interface ResourceEntry {
    readonly id: number;
    readonly folder: boolean;
    readonly at: number;
}

// One folder of the resource tree; what it points at is counted from the tree's start.
const entriesAt = async (read: ReadRange, root: number, at: number): Promise<readonly ResourceEntry[]> => {
    const head = await read(root + at, 16);
    if (head.length < 16) {
        return [];
    }
    const count = Math.min(MAX_ENTRIES, head.readUInt16LE(12) + head.readUInt16LE(14));
    const body = await read(root + at + 16, count * 8);
    return Array.from({ length: Math.floor(body.length / 8) }, (_, index) => {
        const id = body.readUInt32LE(index * 8);
        const points = body.readUInt32LE(index * 8 + 4);
        return { id, folder: points >= 0x8000_0000, at: points % 0x8000_0000 };
    });
};

const resourceReader = (read: ReadRange, sections: readonly Section[], root: number) => {
    // A resource's bytes: under its type and its name, the first language there is.
    const leaf = async (entry: ResourceEntry, most: number): Promise<Buffer | undefined> => {
        const [language] = entry.folder ? await entriesAt(read, root, entry.at) : [entry];
        if (language === undefined || language.folder) {
            return undefined;
        }
        const data = await read(root + language.at, 8);
        const offset = data.length < 8 ? undefined : inSection(sections, data.readUInt32LE(0));
        const size = data.length < 8 ? 0 : data.readUInt32LE(4);
        return offset === undefined || size === 0 || size > most ? undefined : await read(offset, size);
    };
    const ofType = async (type: number): Promise<readonly ResourceEntry[]> => {
        const folder = (await entriesAt(read, root, 0)).find((entry) => entry.id === type && entry.folder);
        return folder === undefined ? [] : await entriesAt(read, root, folder.at);
    };
    return { leaf, ofType };
};

const aligned = (at: number): number => Math.ceil(at / 4) * 4;

// A version resource is blocks in blocks, each its length, its value's length, a zero-ended UTF-16 name, then its value and
// its children: VS_VERSION_INFO > StringFileInfo > a language > the strings.
const versionStrings = (block: Buffer): ReadonlyMap<string, string> => {
    const strings = new Map<string, string>();
    const walk = (from: number, to: number, depth: number): void => {
        let at = from;
        while (at + 6 <= to && strings.size < 64) {
            const length = block.readUInt16LE(at);
            const end = Math.min(to, at + length);
            if (length < 6) {
                return;
            }
            const valueLength = block.readUInt16LE(at + 2);
            let nameEnd = at + 6;
            while (nameEnd + 2 <= end && block.readUInt16LE(nameEnd) !== 0) {
                nameEnd += 2;
            }
            const name = block.toString("utf16le", at + 6, nameEnd);
            const value = aligned(nameEnd + 2);
            if (depth === 3) {
                const text = block.toString("utf16le", value, Math.min(end, value + valueLength * 2));
                strings.set(name, (text.split("\0")[0] ?? "").trim());
            } else if (depth !== 1 || name === "StringFileInfo") {
                // The root's value counts bytes and is skipped; the two folders under it have none.
                walk(aligned(depth === 0 ? value + valueLength : value), end, depth + 1);
            }
            at = aligned(at + length);
        }
    };
    walk(0, block.length, 0);
    return strings;
};

// The images an icon group lists, 14 bytes each after its 6: width (0 is 256) first, the image's own id last.
const nearestIcon = (group: Buffer): number | undefined => {
    const count = group.length < 6 ? 0 : Math.min(64, group.readUInt16LE(4), Math.floor((group.length - 6) / 14));
    const images = Array.from({ length: count }, (_, index) => {
        const at = 6 + index * 14;
        return { size: group.readUInt8(at) || 256, depth: group.readUInt16LE(at + 6), id: group.readUInt16LE(at + 12) };
    });
    // The smallest that is large enough, else the largest; of one size the most colours.
    const [best] = images.toSorted((a, b) => {
        const [enoughA, enoughB] = [a.size >= ICON_WANTED, b.size >= ICON_WANTED];
        if (enoughA !== enoughB) {
            return enoughA ? -1 : 1;
        }
        return (enoughA ? a.size - b.size : b.size - a.size) || b.depth - a.depth;
    });
    return best?.id;
};

const readIcon = async ({ leaf, ofType }: ReturnType<typeof resourceReader>): Promise<Buffer | undefined> => {
    // The first group is the program's own icon, by Windows' rule.
    const [first] = await ofType(RESOURCE.iconGroup);
    const group = first === undefined ? undefined : await leaf(first, MAX_VERSION_BYTES);
    const wanted = group === undefined ? undefined : nearestIcon(group);
    const image = wanted === undefined ? undefined : (await ofType(RESOURCE.icon)).find((entry) => entry.id === wanted);
    return image === undefined ? undefined : await leaf(image, MAX_ICON_BYTES);
};

/** Reads a Windows program; undefined for a file that is none, whatever its name ends in. */
export const readProgram = async (read: ReadRange): Promise<ProgramFacts | undefined> => {
    const dos = await read(0, 64);
    if (dos.length < 64 || dos.toString("latin1", 0, 2) !== "MZ") {
        return undefined;
    }
    const at = dos.readUInt32LE(0x3c);
    const head = await read(at, 24);
    if (head.length < 24 || head.toString("latin1", 0, 4) !== "PE\0\0") {
        return undefined;
    }
    const machine = MACHINES.get(head.readUInt16LE(4));
    const optionalSize = head.readUInt16LE(20);
    const optional = await read(at + 24, optionalSize);
    // The third data directory is the resources'; the directories begin after 96 bytes, or 112 in a 64-bit program.
    const directories = optional.length < 2 ? 0 : optional.readUInt16LE(0) === 0x20b ? 112 : 96;
    const nothing: ProgramFacts = { machine, strings: new Map(), icon: undefined };
    if (optional.length < directories + 24) {
        return nothing;
    }
    const table = await read(at + 24 + optionalSize, Math.min(96, head.readUInt16LE(6)) * 40);
    const sections = Array.from({ length: Math.floor(table.length / 40) }, (_, index): Section => {
        const row = index * 40;
        return {
            address: table.readUInt32LE(row + 12),
            size: Math.max(table.readUInt32LE(row + 8), table.readUInt32LE(row + 16)),
            offset: table.readUInt32LE(row + 20),
        };
    });
    const resources = optional.readUInt32LE(directories + 16);
    const root = resources === 0 ? undefined : inSection(sections, resources);
    if (root === undefined) {
        return nothing;
    }
    const reader = resourceReader(read, sections, root);
    const [version] = await reader.ofType(RESOURCE.version);
    const block = version === undefined ? undefined : await reader.leaf(version, MAX_VERSION_BYTES);
    return { machine, strings: block === undefined ? new Map() : versionStrings(block), icon: await readIcon(reader) };
};
