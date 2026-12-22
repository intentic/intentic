import type { RawRoutes } from "@intentic/contract-serve";
import { answer } from "./machineKit";
import { planFromBundle } from "./arrivals";
import { bundleDownload } from "./bundles";
import { transcribe } from "../speech/speech";
import { definitionDiff } from "./definition";

// The sandbox's own machine as the editor drives it: its engines, its environment's image, bundles, arrivals, its definition, speech, sync, runners, phones, enrolment and the desktop's picture.
// Spread into daemon/raw.ts's table; a route answered here is taken out of unserved.ts.

// The bytes of moving out and in (machine.handler.ts answers the rest): an export downloaded, a sandbox.toml compared, and
// an archive read into a plan.
const moveRoutes = {
    "GET /bundles/download": ({ url }) => bundleDownload(url.searchParams.get(`name`) ?? ``, url.searchParams.get(`ticket`) ?? ``),
    "POST /definition/diff": async ({ request }) => answer(`POST /definition/diff`, definitionDiff(await request.text())),
    "POST /arrivals/plan": () => answer(`POST /arrivals/plan`, planFromBundle()),
} satisfies RawRoutes;

// Dictation over HTTP (speech/speech.ts): one phrase's audio, heard.
const speechRoutes = {
    "POST /speech/transcribe": ({ url }) => answer(`POST /speech/transcribe`, transcribe(url.searchParams.get(`lang`) ?? undefined)),
} satisfies RawRoutes;

export const machineRoutes = {
    ...moveRoutes,
    ...speechRoutes,
} satisfies RawRoutes;
