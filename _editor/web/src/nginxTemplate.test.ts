import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const nginxConf = readFileSync(resolve(import.meta.dirname, `../nginx.conf`), `utf8`);
const entrypoint = readFileSync(resolve(import.meta.dirname, `../entrypoint.sh`), `utf8`);

// The entrypoint's envsubst is RESTRICTED to a named list (an unrestricted one would blank every $uri), so a `${…}` it
// does not name reaches browsers verbatim. deploy-platform.sh waits on one of them, the build id in X-Web-Build: served
// as a literal, a production deploy can only fail on its timeout.
it(`fills every placeholder nginx.conf carries, the build id the deploy waits on among them`, () => {
    const named = /envsubst\s+'([^']*)'[\s\\]*<\s*\/etc\/nginx\/default\.conf\.template/.exec(entrypoint)?.[1] ?? ``;
    const used = [...nginxConf.matchAll(/\$\{(\w+)\}/g)].map((match) => `$${match[1]}`);
    expect(named.split(/\s+/)).toEqual(expect.arrayContaining(used));
    expect(nginxConf).toMatch(/^\s*add_header X-Web-Build "\$\{WEB_BUILD\}"/m);
});

// nginx's first matching regex wins, as here; a response none matches gets the map's default. The map reads
// `<status>:<uri>`, so what a URI is served with depends on whether it was found.
const cacheControlOf = (uri: string, status: number): string | undefined => {
    const block = /map "\$status:\$request_uri" \$cache_control \{([^}]*)\}/.exec(nginxConf)?.[1] ?? ``;
    const rules = [...block.matchAll(/^\s*(\S+)\s+"([^"]*)";/gm)].map((match) => ({ key: match[1] ?? ``, value: match[2] }));
    const hit = rules.find((rule) => rule.key.startsWith(`~`) && new RegExp(rule.key.slice(1)).test(`${status}:${uri}`));
    return (hit ?? rules.find((rule) => rule.key === `default`))?.value;
};

const FOREVER = `public, max-age=31536000, immutable`;

// 2026-10-27: an old container answered 404 for a chunk the new build had just named, the edge kept that 404 for a year
// because it carried "immutable", and /sandbox reloaded in a loop for every browser that preloaded the chunk.
it.each([
    [`/assets/index-a1.js`, 200, FOREVER],
    [`/assets/index-a1.js`, 304, FOREVER],
    [`/assets/index-a1.js`, 206, FOREVER],
    [`/assets/index-a1.js`, 404, `no-store`],
    [`/assets/index-a1.js`, 502, `no-store`],
    [`/fonts/x.woff2`, 404, `no-store`],
    // Each deploy changes these; the worker's own update check has to see its precache list.
    [`/sw.js`, 200, `no-cache`],
    [`/`, 200, `no-store`],
    [`/assets/js/env.js`, 200, `no-store`],
])(`serves %s, answered %i, as %s`, (uri, status, control) => {
    expect(cacheControlOf(uri, status)).toBe(control);
});
