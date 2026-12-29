import { execFileSync } from "node:child_process";

/**
 * `entry`, a module of this source, as one file Node can run: Node, the daemon's own runtime, reads neither a `.js`
 * import that names a `.ts` file nor the workspace packages' source.
 */
export const bundledForNode = async (entry: string): Promise<string> => {
    const { outputs } = await Bun.build({ entrypoints: [entry], target: "node", conditions: "@intentic/src" });
    const [bundle] = outputs;
    if (bundle === undefined) {
        throw new Error(`nothing was bundled for ${entry}`);
    }
    return bundle.text();
};

/** What `probe` prints when Node runs it. */
export const printedOnNode = async (probe: string): Promise<string> =>
    execFileSync("node", ["--input-type=module", "-"], { input: await bundledForNode(probe), encoding: "utf8", timeout: 60_000 });
