import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { basename } from "@intentic/ui/path";
import { foundEntries, nearFolder } from "./usePhoneFind";

const file = (path: string): WorkspaceTreeEntry => ({ name: basename(path), path, type: `file` });
const dir = (path: string): WorkspaceTreeEntry => ({ name: basename(path), path, type: `dir` });
const found = (query: string, listing: readonly WorkspaceTreeEntry[], ranked: readonly string[]) =>
    foundEntries(query, listing, ranked, () => undefined).map(({ node, where }) => [node.path, where]);

it(`shows a folder by its last two names`, () => {
    expect(nearFolder(`web`)).toBe(`web`);
    expect(nearFolder(`web/src`)).toBe(`web/src`);
    expect(nearFolder(`web/src/features/cart`)).toBe(`…/features/cart`);
});

it(`puts this folder's matches first, folders among them and without saying where, and names each file once`, () => {
    expect(found(`cart`, [dir(`web/cart`), file(`web/Cart.vue`), file(`web/App.vue`)], [`api/cart.ts`, `web/Cart.vue`])).toEqual([
        [`web/cart`, undefined],
        [`web/Cart.vue`, undefined],
        [`api/cart.ts`, `api`],
    ]);
});

it(`puts a file named for what was typed before one that only sits in such a folder, keeping the rank within each`, () => {
    expect(found(`drop`, [], [`drop/brand-kit.zip`, `drop/handover.docx`, `docs/dropped.md`, `drop.md`])).toEqual([
        [`docs/dropped.md`, `docs`],
        [`drop.md`, undefined],
        [`drop/brand-kit.zip`, `drop`],
        [`drop/handover.docx`, `drop`],
    ]);
});

it(`keeps the rank as it is for a query no name can hold, like one with a slash`, () => {
    expect(found(`src/ca`, [], [`web/src/cart.ts`, `api/src/cancel.ts`]).map(([path]) => path)).toEqual([`web/src/cart.ts`, `api/src/cancel.ts`]);
});
