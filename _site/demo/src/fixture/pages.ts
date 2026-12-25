import type { Page } from "@intentic/sandbox-contract/events/requests";
import { standalonePage } from "@intentic/sandbox-contract/text/pages";
import { appDataScript, type FiledApp } from "@intentic/sandbox-contract/text/document-app";
import { documentDataScript, type TypedDocument } from "@intentic/sandbox-contract/text/typed-document";
import { PRIYA_CHAT_ID } from "./openChats";

// Documents agents showed in a chat (`show_document`), as the daemon files them: the parts as data, which the app draws,
// inside a page that is their plain copy. The copy here is a line, since nothing in the recording shows it.

const filed = (parts: TypedDocument["parts"], app?: FiledApp): string =>
    `${standalonePage(`<p>A document.</p>`)}${documentDataScript({ parts })}${app === undefined ? `` : appDataScript(app)}`;

// Priya's reconciliation answers with one: the three payouts that do not match beside the count of the ones that do,
// which is the reading a paragraph of numbers makes the reader do themselves.
export const PAYOUTS_PAGE: Page = {
    id: `7c1e9a2b4f`,
    title: `August payouts that don't reconcile`,
    path: `.intentic/records/artifacts/pages/${PRIYA_CHAT_ID}/7c1e9a2b4f.r0.html`,
    document: true,
};
const PAYOUTS: TypedDocument["parts"] = [
    {
        kind: `stats`,
        items: [
            { label: `payouts in August`, value: `412` },
            { label: `settled`, value: `$186,340` },
            { label: `reconcile to the cent`, value: `409`, tone: `good` },
            { label: `refunded after the payout closed`, value: `3 · $2,242`, tone: `warning` },
        ],
    },
    {
        kind: `table`,
        columns: [{ name: `Customer` }, { name: `Paid out` }, { name: `Refunded` }, { name: `Amount, $` }],
        rows: [
            [`Northwind, annual`, `Aug 26`, `Aug 29`, 2180],
            [`Lumen Studio`, `Aug 26`, `Sep 2`, 38],
            [`Harbour Coffee`, `Aug 26`, `Sep 3`, 24],
        ],
    },
];

// Every part there is, for the kit's sample conversation.
export const SPECIMEN_PAGE: Page = {
    id: `4d0b7e93a1`,
    title: `The install hunt, in numbers`,
    path: `.intentic/records/artifacts/pages/cnv_specimen/4d0b7e93a1.r0.html`,
    document: true,
};
const DAYS = [`Aug 1`, `Aug 5`, `Aug 9`, `Aug 13`, `Aug 17`, `Aug 21`, `Aug 25`, `Aug 29`];
const SPECIMEN: TypedDocument["parts"] = [
    { kind: `text`, markdown: `The install job got **four times faster** once the lockfile stopped being rebuilt. What is left is the download.` },
    {
        kind: `stats`,
        items: [
            { label: `Install, now`, value: `41 s`, note: `was 2 min 48 s`, tone: `good` },
            { label: `Runs measured`, value: `212` },
            { label: `Runs that failed`, value: `3`, tone: `bad` },
        ],
    },
    {
        kind: `lines`,
        title: `Install time, median`,
        unit: ` s`,
        x: DAYS,
        series: [
            { name: `Linux`, values: [168, 171, 160, 92, 61, 48, 43, 41] },
            { name: `Windows`, values: [203, 198, 201, 150, null, 96, 88, 84] },
        ],
    },
    {
        kind: `columns`,
        columns: [
            [
                {
                    kind: `bars`,
                    title: `Where the 41 seconds go`,
                    items: [
                        { label: `Download`, value: 24, display: `24 s` },
                        { label: `Link`, value: 11, display: `11 s` },
                        { label: `Build scripts`, value: 6, display: `6 s` },
                    ],
                },
            ],
            [
                {
                    kind: `facts`,
                    items: [
                        { name: `Lockfile`, value: `9.4 MB, 1,852 packages` },
                        { name: `Cache`, value: `Shared by every job of a branch` },
                        { name: `First seen`, value: `The upgrade of July 30` },
                    ],
                },
            ],
        ],
    },
    { kind: `notice`, tone: `warning`, text: `Windows runs on August 17 are missing: the runner was being replaced.` },
    {
        kind: `steps`,
        items: [
            { title: `Keep the lockfile between runs`, state: `done` },
            { title: `Warm the cache from main`, state: `doing`, note: `Two of three jobs read it.` },
            { title: `Drop the build scripts nobody needs`, state: `todo` },
            { title: `Mirror the registry`, state: `failed`, note: `It was slower than the registry itself.` },
        ],
    },
    {
        kind: `graph`,
        title: `What an install waits for`,
        nodes: [
            { id: `lock`, label: `Lockfile` },
            { id: `get`, label: `Download` },
            { id: `link`, label: `Link` },
            { id: `build`, label: `Build scripts` },
        ],
        edges: [
            { from: `lock`, to: `get` },
            { from: `get`, to: `link` },
            { from: `link`, to: `build`, dashed: true },
        ],
    },
    {
        kind: `fold`,
        title: `The slowest packages`,
        parts: [
            {
                kind: `table`,
                columns: [{ name: `Package` }, { name: `Size`, unit: ` MB` }, { name: `Time`, unit: ` s` }],
                rows: [
                    [`electron`, 98.4, 7.1],
                    [`playwright`, 41.2, 3.9],
                    [`esbuild`, 9.8, null],
                ],
            },
        ],
    },
    {
        kind: `actions`,
        items: [
            { label: `Drop the build scripts`, says: `Drop the build scripts nobody needs.` },
            { label: `Leave it here`, says: `That is fast enough, leave it here.` },
        ],
    },
];

// One that is an app: the example of the agents' own reference (seed-skills/intentic/references/document-apps.md), compiled
// as it says there.
export const SPECIMEN_APP_PAGE: Page = {
    id: `9f2c61ab07`,
    title: `What the installs cost in a day`,
    path: `.intentic/records/artifacts/pages/cnv_specimen/9f2c61ab07.r0.html`,
    document: true,
};
const SPECIMEN_APP: FiledApp = {
    needs: [{ write: `reports/install.txt` }],
    module: `AGFzbQEAAAABEANgAX8Bf2ACf38Bf2ABfAADBgUAAQEAAgQFAXABAQEFAwEABAYIAX8BQbCNDAsHGwMGbWVtb3J5AgAFYWxsb2MAAAZoYW5kbGUAAQrWEAUSAEGgjYCAAEEAIABBgIAESRsL4AwEAX8BfAV/AnwgAUEAOgCgjYCAAAJAQdSJgIAAQcmJgIAAEIKAgIAARQ0AQc+JgIAAEIOAgIAAIgItAABBIkcNAEQAAAAAAAAAACEDAkAgAi0AASIBQVBqQf8BcUEJSw0AIAJBAmohAkQAAAAAAAAAACEDA0AgA0QAAAAAAAAkQKIgAUFQakH/AXG4oCEDIAItAAAhASACQQFqIQIgAUFQakH/AXFBCkkNAAsLQQAgAzkDiI2AgAALAkBBh4qAgABB4ImAgAAQgoCAgABFDQBEAAAAAAAAAAAhAwJAQfaJgIAAEIOAgIAAIgEgAS0AAEEiRmoiAi0AACIBQVBqQf8BcUEJSw0AIAJBAWohAkQAAAAAAAAAACEDA0AgA0QAAAAAAAAkQKIgAUFQakH/AXG4oCEDIAItAAAhASACQQFqIQIgAUFQakH/AXFBCkkNAAsLQQAgAzkDiI2AgAALAkACQEGHioCAAEHsiYCAABCCgICAAA0AQQAoApCNgIAAIQQMAQtBAEH2iYCAABCDgICAAC0AAEH0AEYiBDYCkI2AgAALQdSJgIAAQeWJgIAAEIKAgIAAIQVB1ImAgABBioqAgAAQgoCAgAAhBkEAKwOIjYCAACEDQfsAIQJBBCEBA0AgAUGgjYSAAGogAjoAACABQaWKgIAAai0AACECIAFBAWoiByEBIAdB4gBHDQALQQAhAUEAQd4ANgKgjYSAACADEISAgIAAQQAoAqCNhIAAIQhB/QAhAgNAIAggAWpBpI2EgABqIAI6AAAgAUGIi4CAAGotAAAhAiABQQFqIgchASAHQcMARw0AC0GYiYCAAEGAjYCAACAFGyEFIANBKUGoASAEG7giCaIhCgJAAkBB8YmAgABB/ImAgAAgBBsiAS0AACICDQAgCCAHaiEIDAELIAggB2ohByABQQFqIQhBACEBA0AgByABakGkjYSAAGogAjoAACAIIAFqIQIgAUEBaiIEIQEgAi0AACICDQALIAcgBGohCAtB2YiAgAAgBSAGGyEFIApEAAAAAAAATkCjIQpBACEBQf0AIQIDQCAIIAFqQaSNhIAAaiACOgAAIAFBtYyAgABqLQAAIQIgAUEBaiIHIQEgB0E9Rw0AC0EAIQFBACAIIAdqNgKgjYSAACAJEISAgIAAQQAoAqCNhIAAIQhBICECA0AgCCABakGkjYSAAGogAjoAACABQZWMgIAAai0AACECIAFBAWoiByEBIAdBH0cNAAtBACEBQQAgCCAHajYCoI2EgAAgChCEgICAAEEAKAKgjYSAACEIQSAhAgNAIAggAWpBpI2EgABqIAI6AAAgAUHzjICAAGotAAAhAiABQQFqIgchASAHQQ5HDQALAkACQEGSioCAAEGCioCAACAKRAAAAAAAwHJAZBsiAS0AACICDQAgCCAHaiEIDAELIAggB2ohByABQQFqIQhBACEBA0AgByABakGkjYSAAGogAjoAACAIIAFqIQIgAUEBaiIEIQEgAi0AACICDQALIAcgBGohCAtBACEBQSIhAgNAIAggAWpBpI2EgABqIAI6AAAgAUGBiICAAGotAAAhAiABQQFqIgchASAHQdgARw0ACwJAAkAgBS0AACICDQAgCCAHaiEIDAELIAggB2ohByAFQQFqIQhBACEBA0AgByABakGkjYSAAGogAjoAACAIIAFqIQIgAUEBaiIEIQEgAi0AACICDQALIAcgBGohCAtBACEBQd0AIQIDQCAIIAFqQaSNhIAAaiACOgAAIAFBioyAgABqLQAAIQIgAUEBaiIHIQEgB0EKRw0AC0EAIQFBACAIIAdqNgKgjYSAACADEISAgIAAQQAoAqCNhIAAIghBIjoApI2EgABBACAIQQFqIgI2AqCNhIAAAkBB1ImAgABB2omAgAAQgoCAgABFDQBBLCECA0AgCCABakGljYSAAGogAjoAACABQcyLgIAAai0AACECIAFBAWoiByEBIAdBPUcNAAtBACEBQQAgCCAHakEBajYCoI2EgAAgChCEgICAAEEAKAKgjYSAACEIQSAhAgNAIAggAWpBpI2EgABqIAI6AAAgAUGXioCAAGotAAAhAiABQQFqIgchASAHQRFHDQALIAggB2ohAgsgAkH9ADoApI2EgABBACACQQFqNgKgjYSAAEGgjYSAAAtuAQJ/QQAhAgJAIAAQg4CAgAAiAC0AAEEiRw0AIABBAWohAAJAIAEtAAAiA0UNACABQQFqIQEDQCAALQAAIANB/wFxRw0CIABBAWohACABLQAAIQMgAUEBaiEBIAMNAAsLIAAtAABBIkYhAgsgAguzAQEGf0GAjYCAACEBAkBBAC0AoI2AgAAiAkUNAEGgjYCAACEDAkADQCADIgRBAWohAwJAIAJB/wFxQSJHDQAgAyECAkAgAC0AACIFRQ0AQQEhAgNAIAQgAmotAAAgBUH/AXFHDQIgACACaiEFIAJBAWoiBiECIAUtAAAiBQ0ACyAEIAZqIQILIAItAABBIkcNACACLQABQTpGDQILIAMtAAAiAg0ADAILCyACQQJqIQELIAELugEFAX8BfgF/AX4BfyOAgICAAEEgayEBIABEAAAAAAAA4D+gRAAAAAAAAAAAIABEAAAAAAAAAABkG/wHIQJBACEDA0AgASADaiACIAJCCoAiBEIKfn2nQTByOgAAIANBAWohAyACQglWIQUgBCECIAUNAAsgA0F/aiEFQQAoAqCNhIAAIQMDQCADQaSNhIAAaiABIAVqLQAAOgAAIANBAWohAyAFQX9qIgVBf0cNAAtBACADNgKgjYSAAAsLmwUCAEGACAuBBSJ9XX0seyJraW5kIjoiYnV0dG9ucyIsIml0ZW1zIjpbeyJpZCI6InNhdmUiLCJsYWJlbCI6IlNhdmUgdG8gdGhlIHJlcG9ydCIsIm1haW4iOnRydWV9XX0ALHsia2luZCI6Im5vdGljZSIsInRvbmUiOiJ3YXJuaW5nIiwidGV4dCI6Ikl0IHdhcyBub3Qgc2F2ZWQuIn0ALHsia2luZCI6Im5vdGljZSIsInRvbmUiOiJnb29kIiwidGV4dCI6IlNhdmVkLiJ9AHN0YXJ0AGtlcHQAZXZlbnQAcHJlc3MAcnVucwBhbnN3ZXIAd2FybQB0cnVlAHZhbHVlAGZhbHNlAGdvb2QAaWQAcmVmdXNlZABiYWQAIG1pbnV0ZXMgYSBkYXkifV0AeyJwYXJ0cyI6W3sia2luZCI6ImZpZWxkcyIsIml0ZW1zIjpbeyJ0eXBlIjoibnVtYmVyIiwiaWQiOiJydW5zIiwibGFiZWwiOiJSdW5zIGEgZGF5IiwidmFsdWUiOgB9LHsidHlwZSI6InN3aXRjaCIsImlkIjoid2FybSIsImxhYmVsIjoiS2VlcCB0aGUgbG9ja2ZpbGUiLCJ2YWx1ZSI6ACwiYXNrcyI6W3siaWQiOiJzYXZlZCIsIndyaXRlIjoicmVwb3J0cy9pbnN0YWxsLnR4dCIsInRleHQiOiIAXSwia2VlcCI6IgAgcyJ9LHsibGFiZWwiOiJBIGRheSIsInZhbHVlIjoiAH1dfSx7ImtpbmQiOiJzdGF0cyIsIml0ZW1zIjpbeyJsYWJlbCI6Ik9uZSBpbnN0YWxsIiwidmFsdWUiOiIAIG1pbiIsInRvbmUiOiIAAEGIDQsMAAAAAACAakABAAAA`,
};

// The stored bytes, by path, for /workspace/raw.
export const PAGE_FILES: ReadonlyMap<string, string> = new Map([
    [PAYOUTS_PAGE.path, filed(PAYOUTS)],
    [SPECIMEN_PAGE.path, filed(SPECIMEN)],
    [
        SPECIMEN_APP_PAGE.path,
        filed([{ kind: `text`, markdown: `One install takes 41 seconds with the lockfile kept, and 2 min 48 s without it.` }], SPECIMEN_APP),
    ],
]);
