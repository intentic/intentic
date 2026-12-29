// WHAT THE BROWSER TRANSLATES WITH (src-tauri/src/browser/translate/models.json): Mozilla's engine and its models, each by
// the address it is fetched from, its size there and the hash of what is in it. Run `node scripts/translation-models.mjs`
// from _editor/desktop-app and commit what changed; the app fetches nothing that is not named there.
//
// - WHICH MODELS is what Firefox gives its readers on a computer today: the records its own list has, not the ones for
//   Android or for testers.
// - WHERE THEY ARE is the public bucket Mozilla names for them (https://github.com/mozilla/translations). Firefox's own
//   server is Firefox's. Each file there is held to the hash in Firefox's list, and left out where it is another.
// - THE ENGINE is Firefox's WebAssembly, and the script Mozilla made with it as it stands in Firefox's source.
//
// All of it is under the Mozilla Public License 2.0. None of it is kept in this repository or in the app.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const OUT = join(import.meta.dirname, "..", "src-tauri/src/browser/translate/models.json");
const LIST = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections";
const ATTACHED = "https://firefox-settings-attachments.cdn.mozilla.net";
const BUCKET = "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data";
// The commit of Firefox's the script is taken from: one that goes with the engine's release.
const FIREFOX = "https://raw.githubusercontent.com/mozilla-firefox/firefox";
const SCRIPT = "toolkit/components/translations/bergamot-translator/bergamot-translator.js";
const AT_ONCE = 8;

const answered = async (url, options) => {
    const answer = await fetch(url, options);
    if (!answer.ok) {
        throw new Error(`${url} answered ${answer.status}`);
    }
    return answer;
};
const json = async (url) => (await answered(url)).json();
const bytes = async (url) => Buffer.from(await (await answered(url)).arrayBuffer());
const hash = (content) => createHash("sha256").update(content).digest("hex");

const inTurns = async (items, work) => {
    const left = [...items.entries()];
    const made = [];
    await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
            for (let next = left.shift(); next !== undefined; next = left.shift()) {
                made[next[0]] = await work(next[1]);
            }
        }),
    );
    return made;
};

/* THE ENGINE. */
const engine = async () => {
    const { data } = await json(`${LIST}/translations-wasm-v2/records`);
    const [wasm] = data
        .filter(({ name }) => name === "bergamot-translator")
        .toSorted((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));
    const [commit] = await json(`https://api.github.com/repos/mozilla-firefox/firefox/commits?per_page=1&path=${SCRIPT}`);
    const url = `${FIREFOX}/${commit.sha}/${SCRIPT}`;
    const script = await bytes(url);
    if (!script.includes(`"${wasm.release}+`)) {
        throw new Error(`Firefox's script is of another release than its engine, ${wasm.release}`);
    }
    return {
        release: wasm.release,
        script: { url, size: script.length, sha256: hash(script) },
        wasm: { url: `${ATTACHED}/${wasm.attachment.location}`, size: wasm.attachment.size, sha256: wasm.decompressedHash },
    };
};

/* THE MODELS. */
const isForThis = ({ filter_expression: when }) => !when.includes("env.channel") && when !== "env.appinfo.OS == 'Android'";
const KINDS = { model: "model", lex: "lexicalShortlist", vocab: "vocab", srcvocab: "srcVocab", trgvocab: "trgVocab" };

const pairs = async () => {
    const [{ data }, bucket] = await Promise.all([json(`${LIST}/translations-models-v2/records`), json(`${BUCKET}/db/models.json`)]);
    const there = new Map(
        Object.values(bucket.models)
            .flat()
            .map(({ files }) => [files.model.uncompressedHash, files]),
    );
    const named = new Map();
    for (const record of data.filter(isForThis)) {
        const { sourceLanguage: from, targetLanguage: to, version, architecture, fileType, decompressedHash } = record;
        const key = [from, to, version, architecture].join(" ");
        const pair = named.get(key) ?? named.set(key, { from, to, version, records: {} }).get(key);
        pair.records[fileType] = decompressedHash;
    }
    const newest = new Map();
    for (const pair of [...named.values()].toSorted((a, b) => a.version.localeCompare(b.version, "en", { numeric: true }))) {
        const files = there.get(pair.records.model);
        if (files !== undefined) {
            newest.set(`${pair.from} ${pair.to}`, { ...pair, files });
        }
    }
    return [...newest.values()].toSorted((a, b) => `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`));
};

const file = async (path, sha256, isKnown) => {
    const url = `${BUCKET}/${path}`;
    if (isKnown) {
        const { headers } = await answered(url, { method: "HEAD" });
        return { path, size: Number(headers.get("content-length")), sha256 };
    }
    const packed = await bytes(url);
    return hash(gunzipSync(packed)) === sha256 ? { path, size: packed.length, sha256 } : undefined;
};

const models = await inTurns(await pairs(), async ({ from, to, records, files }) => {
    const kinds = Object.keys(KINDS).filter((kind) => kind in records);
    // The bucket's own list has a hash for the model alone.
    const made = await Promise.all(kinds.map((kind) => file(files[KINDS[kind]].path, records[kind], kind === "model")));
    return made.includes(undefined) ? undefined : { from, to, ...Object.fromEntries(kinds.map((kind, at) => [kind, made[at]])) };
});
const whole = models.filter((pair) => pair !== undefined);

await writeFile(OUT, `${JSON.stringify({ engine: await engine(), bucket: `${BUCKET}/`, models: whole }, undefined, 4)}\n`);
console.log(`${whole.length} of ${models.length} pairs in ${OUT}`);
