import { commandWord, EXTENSION, NO_PRODUCT_WORDS, type ProductWords, tileWord } from "./productWords";

// What router/routePattern.ts builds from the real tables, reduced to the names these cases use; its own test holds the
// real tables to it.
const words: ProductWords = {
    place: (id) => [`approvals`, `agents`, `workspace`, `documentation`].includes(id),
    section: (slug) => [`guardrails`, `data`].includes(slug),
    command: (owner, command) =>
        (owner === `builtin` && [`workspace.commandPalette`, `view.agents`, `project.showAll`].includes(command)) ||
        (owner === `intentic.documentation` && command === `documentation.generate`),
};

// An owner's extension names its commands and views after itself and its own work: none of it may leave.
it.each([
    [`builtin`, `workspace.commandPalette`, `workspace.commandPalette`],
    [`intentic.documentation`, `documentation.generate`, `documentation.generate`],
    [`acme.client-portal`, `client-portal.syncInvoices`, EXTENSION],
    // A first-party extension's id does not lend its standing to a command it never declared, nor a built-in's id to others.
    [`intentic.documentation`, `documentation.exportAcme`, EXTENSION],
    [`acme.client-portal`, `workspace.commandPalette`, EXTENSION],
    // The shell registers a command per destination and per project, with the destination's or the project's name in it.
    [`builtin`, `project.focus.acme-invoices`, `project.focus`],
    [`builtin`, `project.showAll`, `project.showAll`],
    [`builtin`, `view.approvals`, `view.approvals`],
    [`builtin`, `view.documentation.acme-invoices`, `view.documentation`],
    [`builtin`, `view.client-portal.acme-invoices`, `view.extension`],
    [`builtin`, `view.settings.guardrails`, `view.settings.guardrails`],
    [`builtin`, `view.settings.guardrails.acme`, `view.settings`],
    [`builtin`, `view.sandbox.client-portal`, `view.sandbox`],
    [`builtin`, `invoices.acme`, `builtin`],
])(`reports %s's command %s as %s`, (owner, command, word) => {
    expect(commandWord(owner, command, words)).toBe(word);
});

it(`reports a tile the product names or the rail's own control, and any other as an extension's`, () => {
    expect([`approvals`, `more`, `client-portal`, `src/checkout.ts`].map((tile) => tileWord(tile, words))).toEqual([
        `approvals`,
        `more`,
        EXTENSION,
        EXTENSION,
    ]);
});

it(`names nothing at all before the product's words are handed in`, () => {
    expect(commandWord(`builtin`, `workspace.commandPalette`, NO_PRODUCT_WORDS)).toBe(`builtin`);
    expect(tileWord(`approvals`, NO_PRODUCT_WORDS)).toBe(EXTENSION);
});
