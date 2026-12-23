#!/usr/bin/env node
// Holds docs/architecture/repo.json, the one map the Documentation view and intentic.dev/docs both draw, to what makes
// it readable and true: its own limits (map.mjs `mapProblems`), every package in exactly one part, every folder it names
// there, docs/guide/ and the map naming each other, and no page beside the map, where neither shows it. The guides'
// titles are drawn from the generated index.json, so that has to match them too.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mapProblems, partsOf } from "../../docs/architecture/map.mjs";
import { leadParagraph, packageOf, PAGE_MAX_WORDS, wordsOf } from "./lib/readme-packages.mjs";
import { root, trackedFiles } from "./lib/repo.mjs";
import { finish } from "./lib/report.mjs";

const read = (path) => readFileSync(join(root, path), "utf8");
const map = JSON.parse(read("docs/architecture/repo.json"));
const index = JSON.parse(read("docs/architecture/index.json"));
const parts = partsOf(map);

const homes = new Set(parts.flatMap((part) => part.packages));
const packages = [...new Set(trackedFiles().flatMap((path) => packageOf(path) ?? []))].filter((dir) => existsSync(join(root, dir)));
const folders = parts.flatMap((part) => [...part.packages, ...(part.areas ?? [])].map((dir) => ({ part, dir })));

// What docs/architecture/ holds. Anything else there is on no page of the app or the website.
const MAP_FILES = new Set(["repo.json", "index.json", "map.mjs", "map.d.mts"].map((name) => `docs/architecture/${name}`));
const unshown = trackedFiles().filter((path) => path.startsWith("docs/architecture/") && !MAP_FILES.has(path) && existsSync(join(root, path)));

const guides = readdirSync(join(root, "docs/guide")).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -".md".length));
const named = new Set([...(map.start ?? []), ...parts.flatMap((part) => part.tasks ?? [])]);
const ids = new Set([...parts, ...(map.groups ?? [])].map((entry) => entry.id));
const indexed = new Map((index.guides ?? []).map((guide) => [guide.id, guide.title]));

const guideProblems = guides.flatMap((id) => {
    const text = read(`docs/guide/${id}.md`);
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
    return [
        title === undefined || leadParagraph(text) === undefined ? `docs/guide/${id}.md needs an H1 and a first sentence saying when you want it` : undefined,
        wordsOf(text) > PAGE_MAX_WORDS ? `docs/guide/${id}.md is ${wordsOf(text)} words, past ${PAGE_MAX_WORDS}` : undefined,
        named.has(id) ? undefined : `docs/guide/${id}.md is under no part's tasks, so nobody finds it`,
        ids.has(id) ? `docs/guide/${id}.md takes the address of the part or group "${id}"` : undefined,
        title !== undefined && indexed.get(id) !== title.replaceAll(/[*_`]/g, "") ? `docs/architecture/index.json does not have docs/guide/${id}.md as it is: run \`intentic-docs check --write\`` : undefined,
    ].filter((problem) => problem !== undefined);
});

finish(
    [
        ["the map in docs/architecture/repo.json is past what a reader takes in at once", mapProblems(map)],
        ["these packages are on no part of the map: add each to the part it belongs to in docs/architecture/repo.json", packages.filter((dir) => !homes.has(dir))],
        ["the map names folders that do not exist", folders.filter(({ dir }) => !existsSync(join(root, dir))).map(({ part, dir }) => `${part.id}: ${dir}`)],
        ["nothing shows these: a page is docs/guide/<id>.md, named by the part it is about in docs/architecture/repo.json, its pictures beside it", unshown],
        ["the guides and the map disagree", [...[...named].filter((id) => !guides.includes(id)).map((id) => `the map names docs/guide/${id}.md, which does not exist`), ...guideProblems]],
    ],
    [`${parts.length} parts hold ${packages.length} packages, ${guides.length} guides`],
);
