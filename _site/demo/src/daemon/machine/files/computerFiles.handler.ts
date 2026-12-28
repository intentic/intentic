import { refuse } from "@intentic/contract-serve";
import type { SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { FIND_HITS_MAX } from "@intentic/sandbox-contract/schemas/computer-files";
import type { Doors } from "../../doors";
import { type DemoHome, HOMES, type HomeFile } from "./homes";

// ADA'S COMPUTERS LISTED AND SEARCHED as a machine's agent answers for one (the machine's tools/browse): a folder with
// the way down to it, a name found across the home folder, and what the computer keeps to itself refused in its words.

type Listing = SandboxHandlerOutput<`computerFiles`, `list`>;
type Entry = Listing[`entries`][number];

const DAY_MS = 86_400_000;
const LOADED = Date.now();

const homeOf = (computer: string): DemoHome => HOMES.get(computer) ?? refuse(`"${computer}" is not connected right now.`, 409);

const pathIn = (home: DemoHome, within: string): string =>
    within === `` ? home.root : `${home.root}${home.separator}${within.replaceAll(`/`, home.separator)}`;

const withinOf = (home: DemoHome, path: string): string => {
    if (path !== home.root && !path.startsWith(`${home.root}${home.separator}`)) {
        return refuse(`"${path}" is outside the folders this computer allows: ${home.root}.`, 403);
    }
    return path.slice(home.root.length + 1).replaceAll(home.separator, `/`);
};

const nameOf = (within: string): string => within.slice(within.lastIndexOf(`/`) + 1);
const parentOf = (within: string): string => within.slice(0, Math.max(0, within.lastIndexOf(`/`)));
const isHidden = (home: DemoHome, within: string): boolean => nameOf(within).startsWith(`.`) || home.hidden.includes(within);
const isClosed = (home: DemoHome, within: string): boolean => home.closed.some((closed) => within === closed || within.startsWith(`${closed}/`));

const sizeOf = ({ body }: HomeFile): number => {
    if (typeof body === `number`) {
        return body;
    }
    return typeof body === `string` ? new TextEncoder().encode(body).length : `make` in body ? body.size : body.length;
};

const entryOf = (home: DemoHome, within: string, found: HomeFile | undefined): Entry => ({
    name: nameOf(within),
    path: pathIn(home, within),
    kind: found === undefined ? `folder` : `file`,
    ...(found === undefined ? {} : { size: sizeOf(found) }),
    modifiedAt:
        LOADED -
        (found?.daysAgo ?? Math.min(...home.files.filter((each) => each.path.startsWith(`${within}/`)).map((each) => each.daysAgo))) * DAY_MS -
        within.length * 60_000,
    ...(isHidden(home, within) ? { hidden: true as const } : {}),
    ...(isClosed(home, within) ? { closed: true as const } : {}),
});

const listed = (home: DemoHome, within: string): Entry[] => {
    const under = within === `` ? `` : `${within}/`;
    const names = new Map<string, HomeFile | undefined>();
    for (const each of home.files.filter(({ path }) => path.startsWith(under))) {
        const [name = ``, ...rest] = each.path.slice(under.length).split(`/`);
        names.set(`${under}${name}`, rest.length === 0 ? each : undefined);
    }
    return [...names]
        .map(([path, found]) => entryOf(home, path, found))
        .toSorted(
            (left, right) =>
                Number(right.kind === `folder`) - Number(left.kind === `folder`) || left.name.localeCompare(right.name, undefined, { numeric: true }),
        );
};

const placesOf = (home: DemoHome): Listing[`places`] =>
    home.places.map(([kind, within]) => ({
        kind,
        name: within === `` ? nameOf(home.root.replaceAll(home.separator, `/`)) : within,
        path: pathIn(home, within),
    }));

const trailOf = (home: DemoHome, within: string): Listing[`trail`] => {
    const parts = within === `` ? [] : within.split(`/`);
    return [
        { name: nameOf(home.root.replaceAll(home.separator, `/`)), path: home.root },
        ...parts.map((name, index) => ({ name, path: pathIn(home, parts.slice(0, index + 1).join(`/`)) })),
    ];
};

const folderOf = (home: DemoHome, path: string | undefined): Listing => {
    const within = path === undefined ? `` : withinOf(home, path);
    if (isClosed(home, within)) {
        return refuse(`"${path}" is a protected place on this computer.`, 403);
    }
    const entries = listed(home, within);
    if (entries.length === 0) {
        return refuse(`There is no folder at "${path}" on this computer.`, 409);
    }
    return { places: placesOf(home), path: pathIn(home, within), trail: trailOf(home, within), entries, total: entries.length };
};

const foundIn = (home: DemoHome, query: string): SandboxHandlerOutput<`computerFiles`, `search`> => {
    const words = query.toLowerCase().split(/\s+/u);
    const matches = home.files
        .filter(
            ({ path }) =>
                !path.split(`/`).some((part) => part.startsWith(`.`)) &&
                !isClosed(home, path) &&
                words.every((word) => nameOf(path).toLowerCase().includes(word)),
        )
        .map((each) => {
            const folder = parentOf(each.path);
            return {
                ...entryOf(home, each.path, each),
                folder: trailOf(home, folder)
                    .map((step) => step.name)
                    .join(home.separator),
                folderPath: pathIn(home, folder),
            };
        })
        .toSorted((left, right) => (right.modifiedAt ?? 0) - (left.modifiedAt ?? 0));
    return { hits: matches.slice(0, FIND_HITS_MAX), ...(matches.length > FIND_HITS_MAX ? { stopped: `many` as const } : {}) };
};

const fileAt = (computer: string, path: string): HomeFile => {
    const home = homeOf(computer);
    const within = withinOf(home, path);
    if (isClosed(home, within)) {
        return refuse(`"${path}" is a protected place on this computer.`, 403);
    }
    return home.files.find((each) => each.path === within) ?? refuse(`There is no file at "${path}" on this computer.`, 409);
};

const PASS_MS = 8 * 60 * 60 * 1000;
const passes = new Map<string, { readonly computer: string; readonly path: string }>();

// A size alone stands for a program or an archive: as many zeros, up to what a visitor's tab should hold.
const FILLER_MAX = 4 * 1024 * 1024;

const bytesOf = async ({ body }: HomeFile): Promise<Uint8Array<ArrayBuffer>> => {
    if (typeof body === `number`) {
        return new Uint8Array(Math.min(body, FILLER_MAX));
    }
    if (typeof body === `string`) {
        return new TextEncoder().encode(body);
    }
    return `make` in body ? ((await body.make()) ?? new Uint8Array(0)) : body;
};

interface Taken {
    readonly name: string;
    readonly bytes: Uint8Array<ArrayBuffer>;
}

/** A computer's file as something else takes it: its name and its bytes. */
export const computerFile = async (computer: string, path: string): Promise<Taken> => {
    const found = fileAt(computer, path);
    return { name: nameOf(found.path), bytes: await bytesOf(found) };
};

/** The file a pass was made for. */
export const ticketedFile = async (ticket: string): Promise<Taken | undefined> => {
    const pass = passes.get(ticket);
    return pass === undefined ? undefined : computerFile(pass.computer, pass.path);
};

export const computerFilesDoors = {
    list: ({ computer, path }) => folderOf(homeOf(computer), path),
    search: ({ computer, query }) => foundIn(homeOf(computer), query),
    ticket: ({ computer, path }) => {
        fileAt(computer, path);
        const ticket = `mt_${crypto.randomUUID().replaceAll(`-`, ``)}`;
        passes.set(ticket, { computer, path });
        return { ticket, expiresAt: Date.now() + PASS_MS };
    },
} satisfies Doors<`computerFiles`>;
