// ONE DOOR TO THE DAEMON'S PLAIN-JSON ROUTES, AND IT IS `sandboxRaw`. A daemon path spelled to `sandboxJson` or
// `sandboxRequest` is a second copy of the route that the contract cannot type, parse, rename or protect: fourteen of
// them were a bare `<T>` cast of whatever came back, six parsed it with a schema written beside the call, and one list
// had two schemas for the same answer. `sandboxRaw(key)` (`_editor/web/src/client/sandbox/sandboxRaw.ts`) takes the
// path, the body and the answer's schema from `RAW_JSON_ROUTES`, one entry per route (`_shared/sandbox-contract`).
//
// Held in the editor outside the client's own door (`client/sandbox/`): a path spelled as a string literal to the
// bare client, and a fetch of a `rawRouteUrl` path, which goes around the client's session and drift handling. A site that
// must stay says why with `// allow(daemon-doors): <reason>`: the three that reach a daemon the page has no session on yet
// are the standing ones.
import { TEST_FILE } from "./lib/repo.mjs";

const EDITOR = /^_editor\/web\/src\//;
// The door's own folder is where the bare client is defined and wrapped; tests and fixtures stand code up by hand.
const DOORS = /^_editor\/web\/src\/client\/sandbox\//;
const SOURCE = /\.(?:ts|mts|vue)$/;
const FIXTURE = /\/(?:testing|fixtures?)\/|\.testing\.ts$|\/testing\.ts$/;

// A path spelled to the bare client, whatever the seam it goes through: `sandboxJson(`/x`)`, `sandboxJson<T>(`/x`)`,
// `deps.sandboxJson(`/x`)`, `(post ?? sandboxRequest)(`/x`)`. A path in a variable is not a spelling, and the extension API's
// own `request`/`json` pass-through takes whatever path the extension names.
const SPELLED = /\bsandbox(?:Json|Request)\b[)\s]*(?:<[^>()]*>)?\(\s*[`'"]\//g;

// A fetch aimed at a path built from the route table: the raw call that waits on none of the client's headers, retries or
// session. Only a window of one statement, since `fetch(` and `rawRouteUrl(` far apart are unrelated.
const AROUND = /\b\w*[fF]etch\w*\s*\(\s*[^;]{0,200}?\brawRouteUrl\s*\(/g;

export const rules = [
    {
        id: "daemon-doors",
        subjects: (path) => EDITOR.test(path) && !DOORS.test(path) && SOURCE.test(path) && !TEST_FILE.test(path) && !FIXTURE.test(path),
        // Comments say what a shape is without being one.
        comments: `code`,
        patterns: [
            { reach: SPELLED, why: () => `a daemon path spelled to sandboxJson/sandboxRequest: call the route by its key through sandboxRaw (RAW_JSON_ROUTES in the contract), and add the route there when it is missing` },
            { reach: AROUND, why: () => `a fetch of a rawRouteUrl path goes around the client's session, retry and drift handling: use sandboxRaw, or say why this call must stay raw` },
        ],
        sort: true,
        heading: `the daemon reached around its one JSON door: call a plain-JSON route through sandboxRaw by its key (add it to RAW_JSON_ROUTES), or say at the site why it must stay raw with \`// allow(daemon-doors): <reason>\``,
    },
];
