import "@intentic/testing/dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type NavGroup, NavRail, Row } from "@intentic/ui";
import { h } from "vue";
import { mounting } from "../../testing/mounting";

// The strip between two NavRail rows belongs to the upper row so clicks in the gap land on it, never on the last row of a
// group where hanging 2px below the row overflows `.ui-softscroll` and brings up a scrollbar for a short list (2027-01-01).
const mount = mounting();

const UTILITIES_CSS = join(import.meta.dir, `../../../../ui/src/styles/utilities.css`);

const gapBridgeSelectors = (): string[] => {
    const css = readFileSync(UTILITIES_CSS, `utf8`).replaceAll(/\/\*[\s\S]*?\*\//g, ``);
    const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
        .filter(([, , body]) => body!.includes(`inset: 100% 0 calc(var(--spacing) * -0.5)`))
        .map(([, selector]) => selector!.trim());
    expect(rules).toHaveLength(1);
    return rules[0]!.split(`,`).map((part) => part.trim().replace(/::after$/, ``));
};

const matchesBridge = (row: Element, selectors: readonly string[]): boolean => selectors.some((selector) => row.matches(selector));

it(`bridges the gap between NavRail rows without hanging past the last row (wrapped links)`, () => {
    const selectors = gapBridgeSelectors();
    const groups: NavGroup<{ slug: string; label: string }>[] = [
        {
            key: `boards`,
            items: [
                { slug: `issues`, label: `Issues & PRs` },
                { slug: `pipelines`, label: `Pipelines` },
                { slug: `problems`, label: `Problems` },
            ],
        },
    ];
    const root = mount(
        {
            render: () =>
                h(
                    NavRail,
                    { groups },
                    {
                        pinned: () => h(`a`, { href: `/inbox` }, [h(Row, { as: `div`, density: `dense`, interactive: true, title: `Everything` })]),
                        row: ({ item }: { item: { slug: string; label: string } }) =>
                            h(`a`, { href: `/${item.slug}` }, [h(Row, { as: `div`, density: `dense`, interactive: true, title: item.label })]),
                    },
                ),
        },
    );
    const rows = [...root.querySelectorAll(`[data-row]`)];
    expect(rows.map((row) => [row.textContent?.trim(), matchesBridge(row, selectors)])).toEqual([
        [`Everything`, false],
        [`Issues & PRs`, true],
        [`Pipelines`, true],
        [`Problems`, false],
    ]);
});

it(`bridges the gap between direct button rows without hanging past the last row`, () => {
    const selectors = gapBridgeSelectors();
    const groups: NavGroup<{ key: string; label: string }>[] = [
        {
            key: `places`,
            items: [
                { key: `a`, label: `Alpha` },
                { key: `b`, label: `Beta` },
                { key: `c`, label: `Gamma` },
            ],
        },
    ];
    const root = mount(
        {
            render: () =>
                h(
                    NavRail,
                    { groups },
                    {
                        row: ({ item }: { item: { key: string; label: string } }) =>
                            h(Row, { as: `button`, density: `dense`, title: item.label }),
                    },
                ),
        },
    );
    const rows = [...root.querySelectorAll(`[data-row]`)];
    expect(rows.map((row) => [row.textContent?.trim(), matchesBridge(row, selectors)])).toEqual([
        [`Alpha`, true],
        [`Beta`, true],
        [`Gamma`, false],
    ]);
});
