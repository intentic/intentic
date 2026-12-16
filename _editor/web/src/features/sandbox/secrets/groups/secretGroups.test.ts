// The page's sections and its "Needs attention" list from the groups the daemon files each entry under: named groups
// first by name, the reader's own words after; a service named by its connection; one group's same debt said once.
import type { SecretGroup, SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import { secretRow, type SecretRow } from "../secretRows";
import { attentionItems, CLUSTER_MIN, groupOf, movableGroups, secretSections } from "./secretGroups";

const row = (key: string, group: SecretGroup, over: Partial<SecretInventoryEntry> = {}, extra: Partial<SecretRow> = {}): SecretRow => ({
    ...secretRow({ key, kind: `env`, status: `set`, storedAt: `the sandbox`, revealable: true, group, ...over }, { capabilities: [], extensions: [] }),
    ...extra,
});

const stack: SecretGroup = { key: `#shop-api`, by: `stack`, name: `shop-api` };
const service: SecretGroup = { key: `#github.com`, by: `service`, name: `github.com` };
const prefix: SecretGroup = { key: `#acme`, by: `name`, name: `ACME` };
const other: SecretGroup = { key: `@other`, by: `other` };
const computers: SecretGroup = { key: `@computers`, by: `computers` };

it(`orders named groups by name before computers and the rest, and keeps each group's rows in the order they came`, () => {
    const sections = secretSections([row(`X`, other), row(`PIN`, computers), row(`DB_URL`, stack), row(`ACME__A`, prefix), row(`REDIS_URL`, stack)]);
    expect(sections.map((section) => section.label)).toEqual([`ACME`, `shop-api`, `Computers`, `Other`]);
    expect(sections.find((section) => section.key === `#shop-api`)?.rows.map((held) => held.entry.key)).toEqual([`DB_URL`, `REDIS_URL`]);
});

it(`draws a name prefix as code, and nothing else`, () => {
    const sections = secretSections([row(`ACME__A`, prefix), row(`DB_URL`, stack)]);
    expect(sections.map((section) => [section.label, section.mono])).toEqual([
        [`ACME`, true],
        [`shop-api`, false],
    ]);
});

it(`names a service by its connection where the connection has a name, and by its domain otherwise`, () => {
    const withBrand = secretSections([row(`github`, service, { kind: `capability` }, { brand: `GitHub` }), row(`GH_TOKEN`, service)]);
    expect(withBrand[0]?.label).toBe(`GitHub`);
    expect(secretSections([row(`A`, service), row(`B`, service)])[0]?.label).toBe(`github.com`);
});

it(`files an entry from a daemon older than groups by where it is stored`, () => {
    expect(groupOf({ kind: `device` }).by).toBe(`computers`);
    expect(groupOf({ kind: `capability` }).by).toBe(`connections`);
    expect(groupOf({ kind: `env` }).by).toBe(`other`);
});

it(`offers every group with a name of its own as somewhere to move to`, () => {
    expect(movableGroups(secretSections([row(`X`, other), row(`DB_URL`, stack), row(`github`, service, {}, { brand: `GitHub` })]))).toEqual([
        { label: `GitHub`, name: `github.com` },
        { label: `shop-api`, name: `shop-api` },
    ]);
});

it(`says one group's same debt once from ${CLUSTER_MIN} rows, after the single rows, and leaves fewer as rows`, () => {
    const accounts: SecretGroup = { key: `@accounts`, by: `accounts` };
    const short = (key: string, group: SecretGroup): SecretRow => row(key, group, { tooShort: [key] });
    const items = attentionItems([short(`ROUTER`, other), short(`a1`, accounts), short(`a2`, accounts), short(`PIN`, computers), short(`a3`, accounts)]);
    expect(items.map((item) => (`row` in item ? item.row.entry.key : `${item.cluster.label}×${item.cluster.rows.length}`))).toEqual([`ROUTER`, `PIN`, `Accounts×3`]);
});
