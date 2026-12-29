import { deploymentRuntimeConfig, devApiUrl, devRuntimeConfig } from "../vite.runtime-config";

// /assets/js/env.js as the dev server answers it and a build emits it (vite.runtime-config.ts): a classic script that
// sets window.env, made from the environment files and never read from the source tree.

/** What a page's `window.env` is after `script` runs. */
const envAfter = (script: string): unknown => {
    const page: { location: { origin: string }; env?: unknown } = { location: { origin: `https://app.test` } };
    new Function(`window`, script)(page);
    return page.env;
};

it(`sets window.env: the dev api's address in dev, and in a build the placeholders entrypoint.sh fills at container start`, async () => {
    expect([devApiUrl({}), devApiUrl({ API_URL: `` })]).toEqual([`https://localhost:6480`, `https://localhost:6480`]);
    expect(envAfter(await devRuntimeConfig({ API_URL: `https://api.test:9` }))).toMatchObject({
        production: false,
        api: { url: `https://api.test:9` },
    });
    const deployment = await deploymentRuntimeConfig();
    expect(envAfter(deployment)).toMatchObject({ production: true, api: { url: `$API_URL` } });
    expect(deployment).toContain(`$POSTHOG_KEY`);
});
