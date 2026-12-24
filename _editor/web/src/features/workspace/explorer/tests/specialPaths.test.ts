import { MEMORY_FILE } from "@intentic/constants";
import { PUBLIC_DIR, REFERENCE_DIR } from "@intentic/workspace-ignore/constants";
import { vocabularyFor } from "../../../../workbench/views/vocabulary";
import { specialChip } from "../specialPaths";

// A role the sandbox enforces and the name doesn't state: the chip is the only place the tree says so. The outbox is the
// one warning, since what lands there is on the open internet; a memory file counts wherever it sits.
test("marks the reserved top-level folders and every memory file, and no lookalike", () => {
    const toneOf = (path: string): string | undefined => specialChip(path, vocabularyFor(`developer`))?.tone;
    expect([REFERENCE_DIR, PUBLIC_DIR, MEMORY_FILE, `shop/${MEMORY_FILE}`].map(toneOf)).toEqual([`neutral`, `warning`, `neutral`, `neutral`]);
    expect([`app/${PUBLIC_DIR}`, `app/${REFERENCE_DIR}`, `shop/MY-${MEMORY_FILE}`, `README.md`].filter((path) => toneOf(path) !== undefined)).toEqual([]);
});

test("a chip says what the role is, in the audience's own words", () => {
    const said = (audience: "developer" | "maker") => specialChip(PUBLIC_DIR, vocabularyFor(audience))?.tooltip.title;
    expect([said(`developer`), said(`maker`)]).toEqual([`Open internet`, `Anyone with link`]);
});
