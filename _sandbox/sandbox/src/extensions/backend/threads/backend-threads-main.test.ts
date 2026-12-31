import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Every module Node loads for `entry`, the unused parts of each included: a bundle would leave those out.
const loadedBy = (entry: string): readonly string[] => {
    const loaded = new Set([entry]);
    const typescript = new Bun.Transpiler({ loader: "ts" });
    for (const file of loaded) {
        for (const { path } of typescript.scanImports(readFileSync(file, "utf8"))) {
            const found = Bun.resolveSync(path, dirname(file));
            if (found.startsWith("/")) {
                loaded.add(found);
            }
        }
    }
    return [...loaded];
};

it("holds no schema on the main thread, which would cost every sandbox as much as the extensions' own code", () => {
    const loaded = loadedBy(fileURLToPath(new URL("./backend-threads-main.ts", import.meta.url)));
    expect(loaded.filter((file) => /\/zod\/|\/schemas\//.test(file))).toEqual([]);
    expect(loaded.length).toBeLessThan(40);
});
