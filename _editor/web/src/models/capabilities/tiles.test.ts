import { type CapabilityCatalogEntry, instancesOf } from "@intentic/capability-catalog";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { setLocale } from "@intentic/ui/i18n";
import { isIconName } from "@intentic/ui/icons";
import { declaredEntry } from "./catalogCopy";
import { KIND_ICONS, kindIcon } from "./kinds/kindIcons";
import { catalogEntries, contributedTiles, entryIcon, openingName, suggestName, withConnectionPickers, withIdentityPicker } from "./tiles";

// Join between a tile and the connections it's answerable for. Each case is one somebody hit: a tile owning two
// providers, two extensions declaring the same connector, a repeat add that must not overwrite the connection
// beside it.

const tile = (overrides: Partial<CapabilityCatalogEntry> = {}): CapabilityCatalogEntry => ({
    id: `sql`,
    name: `SQL`,
    kind: `cli`,
    category: `data`,
    description: `Query a database.`,
    fields: [],
    ...overrides,
});

test(`uses a connection's own drawing, then its kind when the drawing is absent or unknown`, () => {
    expect(entryIcon(tile({ icon: `database` }))).toBe(`database`);
    expect(entryIcon(tile({ icon: `unavailable` }))).toBe(`terminal`);
    expect(entryIcon(tile())).toBe(`terminal`);
    expect(kindIcon(`newer-kind`)).toBe(`bolt`);
});

test(`the built-in catalog and the map use the same icon for each connection kind`, () => {
    for (const entry of catalogEntries([], [])) {
        expect(entryIcon(entry)).toBe(KIND_ICONS[entry.kind]);
        if (entry.icon !== undefined) {
            expect(isIconName(entry.icon)).toBe(true);
        }
    }
});

const instance = (id: string, kind: string, config: Record<string, string> = {}): CapabilitySummary =>
    ({ id, kind, status: { state: `active` }, config }) as CapabilitySummary;

const extension = (id: string, capabilities: unknown[]): ExtensionSummary =>
    ({ id, manifest: { contributes: { capabilities } } }) as unknown as ExtensionSummary;

// A per-kind match would wrongly claim every cli capability, including ones the GitHub tile owns.
test(`matches the instances of a tile's own providers, not every instance of its kind`, () => {
    const sql = tile({
        fields: [
            {
                key: `provider`,
                label: `Engine`,
                options: [
                    { value: `postgres`, label: `Postgres` },
                    { value: `mysql`, label: `MySQL` },
                ],
            },
        ],
    });
    const all = [
        instance(`shop`, `cli`, { provider: `postgres` }),
        instance(`legacy`, `cli`, { provider: `mysql` }),
        instance(`gh`, `cli`, { provider: `github` }),
    ];

    expect(instancesOf(sql, all).map((found) => found.id)).toEqual([`shop`, `legacy`]);
});

// A tile pinning its discriminator to one value, and a single-card kind with no discriminator at all.
test(`matches a pinned provider exactly, and everything of a kind that has no discriminator`, () => {
    const reddit = tile({ id: `reddit`, kind: `browser`, fields: [{ key: `platform`, label: `Site`, value: `reddit` }] });
    const ssh = tile({ id: `ssh`, kind: `ssh`, fields: [{ key: `host`, label: `Host` }] });
    const all = [
        instance(`reddit`, `browser`, { platform: `reddit` }),
        instance(`x`, `browser`, { platform: `x` }),
        instance(`ops-box`, `ssh`, { host: `ops.acme.dev` }),
        instance(`build-box`, `ssh`, { host: `build.acme.dev` }),
    ];

    expect(instancesOf(reddit, all).map((found) => found.id)).toEqual([`reddit`]);
    expect(instancesOf(ssh, all).map((found) => found.id)).toEqual([`ops-box`, `build-box`]);
});

// Silent-overwrite trap: a colliding name suggestion would upsert the connection the user is looking at, unwarned.
test(`suggests the first free name so a repeat add is an add`, () => {
    const reddit = tile({ id: `reddit`, kind: `browser` });

    expect(suggestName(reddit, [])).toBe(`reddit`);
    expect(suggestName(reddit, [instance(`reddit`, `browser`)])).toBe(`reddit-2`);
    expect(suggestName(reddit, [instance(`reddit`, `browser`), instance(`reddit-2`, `browser`)])).toBe(`reddit-3`);
});

// Once the service has said whose token it is, a second connection is named for that account rather than counted:
// `github-ada` in a tool prefix says which one, `github-2` does not. The first stays bare, and a taken qualified name
// still bumps rather than overwriting.
test(`names a repeat connection for the account the probe identified`, () => {
    const github = tile({ id: `github`, kind: `cli` });

    expect(suggestName(github, [], `ada`)).toBe(`github`);
    expect(suggestName(github, [instance(`github`, `cli`)], `ada`)).toBe(`github-ada`);
    expect(suggestName(github, [instance(`github`, `cli`)], `Ada Lovelace (Org)`)).toBe(`github-ada-lovelace-org`);
    expect(suggestName(github, [instance(`github`, `cli`), instance(`github-ada`, `cli`)], `ada`)).toBe(`github-ada-2`);
    expect(suggestName(github, [instance(`github`, `cli`)], `···`)).toBe(`github-2`);
});

// A singleton tile is the opposite case: the id is the instance, so re-picking it must land on what exists.
test(`never bumps the name of a one-per-sandbox tile`, () => {
    const docker = tile({ id: `docker`, kind: `docker`, singleton: true });

    expect(suggestName(docker, [instance(`docker`, `docker`)])).toBe(`docker`);
});

// Identity picker exists because the manifest can't know instance state; with none, the field disappears rather
// than inviting a dangling free-text id.
test(`offers the identities that exist, and drops the field entirely when none do`, () => {
    const reddit = tile({
        id: `reddit`,
        kind: `browser`,
        fields: [
            { key: `identity`, label: `Identity` },
            { key: `note`, label: `Note` },
        ],
    });

    expect(withIdentityPicker(reddit, []).fields.map((field) => field.key)).toEqual([`note`]);

    const withOne = withIdentityPicker(reddit, [`ada`]);
    expect(withOne.fields[0]?.options).toEqual([
        { value: ``, label: `Standalone` },
        { value: `ada`, label: `ada` },
    ]);
    // Standalone is the empty value, so a config without an identity carries no key rather than an empty one.
    expect(withOne.fields[0]?.options?.[0]?.value).toBe(``);
    // Every other kind of tile is untouched, including its object identity.
    const cli = tile();
    expect(withIdentityPicker(cli, [`ada`])).toBe(cli);
});

// A field naming another connection is answered from the connections that exist: their names after the empty choice,
// which says in the field's own placeholder what leaving it empty means; none to pick leaves it with no options at all.
test(`makes a field naming another connection a picker of the ones its kind and card allow`, () => {
    const identity = tile({
        id: `identity`,
        kind: `identity`,
        fields: [
            { key: `email`, label: `Email` },
            { key: `mailbox`, label: `Code mailbox`, placeholder: `None`, connection: { kind: `cli`, provider: `imap` } },
            { key: `exit`, label: `Browse through`, connection: { kind: `exit` } },
        ],
    });
    const live = [instance(`mail`, `cli`, { provider: `imap` }), instance(`github`, `cli`, { provider: `github` })];

    const picked = withConnectionPickers(identity, live);

    expect(picked.fields[1]?.options).toEqual([
        { value: ``, label: `None` },
        { value: `mail`, label: `mail` },
    ]);
    // No Geo exit is connected: no options, which the row reads as "nothing to pick yet".
    expect(picked.fields[2]?.options).toEqual([]);
    expect(picked.fields[0]).toBe(identity.fields[0]);
    // A tile with no such field is returned as is.
    const plain = tile();
    expect(withConnectionPickers(plain, live)).toBe(plain);
    // The built-in disk's `via` lists the connected computers, through the catalog the page reads.
    const disk = catalogEntries([], [instance(`rog`, `device`, { platform: `windows` })]).find((entry) => entry.id === `netdisk`);
    expect(disk?.fields.find((field) => field.key === `via`)?.options?.map((option) => option.value)).toEqual([``, `rog`]);
});

// The grid lists every tile and opens one form: the words of all the others were made, and thrown away, before it drew.
test(`makes a tile's form when its fields are read, and again in the language the reader changes to`, async () => {
    const ssh = catalogEntries([], []).find((entry) => entry.id === `ssh`)!;
    const labels = (): (string | undefined)[] => ssh.fields.map((field) => field.label);
    const english = labels();
    expect(ssh.fields).toBe(ssh.fields);
    expect(english).toEqual(declaredEntry(ssh).fields.map((field) => field.label));
    await setLocale(`pl`);
    try {
        expect(labels()).not.toEqual(english);
    } finally {
        await setLocale(`en`);
    }
    expect(labels()).toEqual(english);
});

// First declaration of a kind+id wins (contributionRegistry's precedent); two extensions shipping `github` must not
// yield two tiles.
test(`derives one tile per kind+id, whichever extension declared it first`, () => {
    const tiles = contributedTiles([
        extension(`a`, [{ id: `github`, kind: `cli`, catalog: { name: `GitHub`, category: `code`, description: `Issues and PRs.` }, fields: [] }]),
        extension(`b`, [
            { id: `github`, kind: `cli`, catalog: { name: `GitHub (fork)`, category: `code`, description: `A second opinion.` }, fields: [] },
            { id: `gitlab`, kind: `cli`, catalog: { name: `GitLab`, category: `code`, description: `Merge requests.` }, fields: [] },
        ]),
    ]);

    expect(tiles.map((entry) => entry.name)).toEqual([`GitHub`, `GitLab`]);
});

// An edit keeps the connection's name; an add suggests a free one; a machine arriving from desktop sync brings its own,
// chosen, so the two doors fold into one row.
test(`opens the form on the connection's name, a free one, or the arriving machine's`, () => {
    const linux = tile({ id: `linux`, kind: `device` });
    const taken = [instance(`linux`, `device`)];

    expect(openingName(linux, instance(`linux`, `device`), taken, ``)).toEqual({ name: `linux`, chosen: false });
    expect(openingName(linux, undefined, taken, ``)).toEqual({ name: `linux-2`, chosen: false });
    expect(openingName(linux, undefined, taken, `radarsu-rog`)).toEqual({ name: `radarsu-rog`, chosen: true });
    // Editing wins over an arriving machine: the connection being edited keeps its own name.
    expect(openingName(linux, instance(`omen`, `device`), taken, `radarsu-rog`)).toEqual({ name: `omen`, chosen: false });
});
