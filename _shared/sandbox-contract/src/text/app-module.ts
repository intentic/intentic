// THE MODULE OF A DOCUMENT THAT IS AN APP (document-app.ts), as the daemon checks it and the reader's app runs it. Without
// the schemas, since a worker that is to be there at once loads this.
//
//   memory                    exported
//   alloc(len) -> ptr         room for the next event, `len` bytes of UTF-8
//   handle(ptr, len) -> ptr   the screen: its length as four bytes, little end first, then its UTF-8

export const APP_MODULE_MAX_BYTES = 2 * 1024 * 1024;
export const APP_EXPORTS = { memory: "memory", alloc: "function", handle: "function" } as const;

/** What is wrong with a module before it is ever run, by what `WebAssembly.Module` says of it, in words its writer can act on. */
export const moduleFaults = (
    imported: readonly { readonly module: string; readonly name: string }[],
    exports: readonly { readonly name: string; readonly kind: string }[],
): readonly string[] => {
    const imports = imported.map(({ module: from, name }) => `${from}.${name}`);
    const exported = new Map(exports.map(({ name, kind }) => [name, kind]));
    const missing = Object.entries(APP_EXPORTS).filter(([name, kind]) => exported.get(name) !== kind);
    return [
        ...(imports.length === 0
            ? []
            : [`The module imports ${imports.slice(0, 8).join(", ")}. An app is given nothing, so it must import nothing.`]),
        ...missing.map(([name, kind]) => `The module does not export the ${kind} "${name}".`),
    ];
};
