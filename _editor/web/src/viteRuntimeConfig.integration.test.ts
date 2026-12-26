import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { devApiUrl } from "../vite.runtime-config";

// /assets/js/env.js as the dev server answers it and a build emits it (vite.runtime-config.ts): a classic script that
// sets window.env, made from the environment files and never read from the source tree.

const PLUGIN = fileURLToPath(new URL(`../vite.runtime-config.ts`, import.meta.url));

/** What a page's `window.env` is after each script runs. */
interface Made {
    readonly dev: Record<string, unknown>;
    readonly deployment: Record<string, unknown>;
    readonly deploymentSource: string;
}

// Bundled by a plain node: under this package's DOM preload esbuild's API refuses to load (its Uint8Array is the window's).
const make = (): Made => {
    const script = `
        import { devRuntimeConfig, deploymentRuntimeConfig } from ${JSON.stringify(PLUGIN)};
        const run = (code) => { const page = { location: { origin: "https://app.test" } }; new Function("window", code)(page); return page.env; };
        const deploymentSource = await deploymentRuntimeConfig();
        const dev = run(await devRuntimeConfig({ API_URL: "https://api.test:9" }));
        process.stdout.write(JSON.stringify({ dev, deployment: run(deploymentSource), deploymentSource }));
    `;
    // SAFETY: the script above writes exactly this shape, and the expectations below read every field.
    return JSON.parse(execFileSync(`node`, [`--input-type=module`, `-e`, script], { encoding: `utf8` })) as Made;
};

it(`sets window.env: the dev api's address in dev, and in a build the placeholders entrypoint.sh fills at container start`, () => {
    expect([devApiUrl({}), devApiUrl({ API_URL: `` })]).toEqual([`https://localhost:6480`, `https://localhost:6480`]);
    const { dev, deployment, deploymentSource } = make();
    expect(dev).toMatchObject({ production: false, api: { url: `https://api.test:9` } });
    expect(deployment).toMatchObject({ production: true, api: { url: `$API_URL` } });
    expect(deploymentSource).toContain(`$POSTHOG_KEY`);
});
