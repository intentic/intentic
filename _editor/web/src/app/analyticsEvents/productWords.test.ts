import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { AREAS, commandWord, EXTENSION, NO_PRODUCT_WORDS, type ProductWords, tileWord } from "./productWords";

// What router/routePattern.ts builds from the real tables, reduced to the names these cases use; its own test holds the
// real tables to it.
const words: ProductWords = {
    place: (id) => [`approvals`, `agents`, `workspace`, `documentation`].includes(id),
    section: (slug) => [`guardrails`, `data`].includes(slug),
    command: (owner, command) =>
        (owner === `builtin` && [`workspace.commandPalette`, `view.agents`, `project.showAll`].includes(command)) ||
        (owner === `intentic.documentation` && command === `documentation.generate`),
};

describe(`commandWord`, () => {
    it(`reports a command the product declares by its own id`, () => {
        expect(commandWord(`builtin`, `workspace.commandPalette`, words)).toBe(`workspace.commandPalette`);
        expect(commandWord(`builtin`, `view.agents`, words)).toBe(`view.agents`);
        expect(commandWord(`intentic.documentation`, `documentation.generate`, words)).toBe(`documentation.generate`);
    });

    // An owner's extension names its commands after itself and its own work: none of it may leave.
    it(`reports any other extension's command as an extension's, whatever it is called`, () => {
        expect(commandWord(`acme.client-portal`, `client-portal.syncInvoices`, words)).toBe(EXTENSION);
        // A first-party extension's id does not lend its standing to a command it never declared.
        expect(commandWord(`intentic.documentation`, `documentation.exportAcme`, words)).toBe(EXTENSION);
        // Nor does a built-in's id, contributed by someone else.
        expect(commandWord(`acme.client-portal`, `workspace.commandPalette`, words)).toBe(EXTENSION);
    });

    // The shell registers a command per destination and per project, with the destination's or the project's name in it.
    it(`reports a built-in whose id holds a name by its family`, () => {
        expect(commandWord(`builtin`, `project.focus.acme-invoices`, words)).toBe(`project.focus`);
        expect(commandWord(`builtin`, `project.showAll`, words)).toBe(`project.showAll`);
        expect(commandWord(`builtin`, `view.approvals`, words)).toBe(`view.approvals`);
        expect(commandWord(`builtin`, `view.documentation.acme-invoices`, words)).toBe(`view.documentation`);
        expect(commandWord(`builtin`, `view.client-portal`, words)).toBe(`view.extension`);
        expect(commandWord(`builtin`, `view.client-portal.acme-invoices`, words)).toBe(`view.extension`);
        expect(commandWord(`builtin`, `view.settings.guardrails`, words)).toBe(`view.settings.guardrails`);
        expect(commandWord(`builtin`, `view.sandbox.data`, words)).toBe(`view.sandbox.data`);
        expect(commandWord(`builtin`, `view.sandbox.client-portal`, words)).toBe(`view.sandbox`);
        expect(commandWord(`builtin`, `view.settings.guardrails.acme`, words)).toBe(`view.settings`);
        expect(commandWord(`builtin`, `invoices.acme`, words)).toBe(`builtin`);
    });

    it(`names nothing at all before the product's words are handed in`, () => {
        expect(commandWord(`builtin`, `workspace.commandPalette`, NO_PRODUCT_WORDS)).toBe(`builtin`);
        expect(commandWord(`builtin`, `view.approvals`, NO_PRODUCT_WORDS)).toBe(`view.extension`);
    });
});

describe(`tileWord`, () => {
    it(`keeps a place the product names and the rail's own controls`, () => {
        expect(tileWord(`approvals`, words)).toBe(`approvals`);
        expect(tileWord(`agents`, words)).toBe(`agents`);
        expect(tileWord(`more`, words)).toBe(`more`);
        expect(tileWord(`new-agent`, words)).toBe(`new-agent`);
    });

    it(`reports any other tile as an extension's`, () => {
        expect(tileWord(`client-portal`, words)).toBe(EXTENSION);
        expect(tileWord(`src/checkout.ts`, words)).toBe(EXTENSION);
        expect(tileWord(`approvals`, NO_PRODUCT_WORDS)).toBe(EXTENSION);
    });
});

// A region named anywhere but in AREAS would be masked to stars on its way out and count as no region at all, so
// every `data-area` the editor and the kit write is held to the set here, where the miss is seen.
describe(`the regions the app marks`, () => {
    const roots = [join(repoRoot(import.meta.url), `_editor/web/src`), join(repoRoot(import.meta.url), `_editor/ui/src`)];
    const sources = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                return entry.name === `node_modules` ? [] : sources(path);
            }
            return /\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith(`.test.ts`) ? [path] : [];
        });
    // A static `data-area="rail"`, and the backticked words a binding chooses between (`:data-area="menu ? `menu` : …"`,
    // `"data-area": sheet ? `sheet` : …`, a pass-through's `'data-area': `sheet``).
    const STATIC = /(?<![:\w])data-area="([a-z-]+)"/g;
    const BOUND = /(?::data-area="|["']data-area["']\s*:)(.*)/;
    const named = (source: string): string[] =>
        source.split(`\n`).flatMap((line) => [
            ...[...line.matchAll(STATIC)].map((match) => match[1] ?? ``),
            ...[...(BOUND.exec(line)?.[1] ?? ``).matchAll(/`([a-z-]+)`/g)].map((match) => match[1] ?? ``),
        ]);

    it(`names each one from AREAS`, () => {
        const marks = roots.flatMap(sources).flatMap((file) => named(readFileSync(file, `utf8`)).map((word) => ({ file, word })));
        expect(marks.length).toBeGreaterThan(10);
        expect(marks.filter(({ word }) => !AREAS.has(word))).toEqual([]);
    });
});
