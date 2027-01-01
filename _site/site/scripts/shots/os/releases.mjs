// THE NEWEST RELEASE of each program /os/ shows, with the checksum its makers publish: what is downloaded is run, so a file
// that is not the one they named is refused.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const ask = async (url, headers = {}) => {
    const answer = await fetch(url, { headers: { "user-agent": "shots", ...headers }, signal: AbortSignal.timeout(60_000) });
    if (!answer.ok) {
        throw new Error(`${url} answered ${answer.status}`);
    }
    return answer;
};
const read = async (url) => (await ask(url)).text();

const ordered = (versions) => [...new Set(versions)].toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }));

/** The versions of finished Linux builds a folder of blender.org lists, newest first: betas have a word after the number. */
export const blenderBuilds = (page) => ordered([...page.matchAll(/"blender-(\d+\.\d+\.\d+)-linux-x64\.tar\.xz"/gu)].map(([, version]) => version));
/** Its folders, newest first. */
export const blenderFolders = (page) => ordered([...page.matchAll(/"Blender(\d+\.\d+)\/"/gu)].map(([, version]) => version));
/** The checksum a list of them has for `file`. */
export const checksumOf = (list, file) => {
    const line = list.split("\n").find((each) => each.trim().endsWith(file));
    const [sum] = line?.trim().split(/\s+/u) ?? [];
    if (!/^[\da-f]{64}$/u.test(sum ?? "")) {
        throw new Error(`no checksum for ${file}`);
    }
    return sum;
};

const BLENDER = "https://download.blender.org/release";
// Mirrors of it, each run by somebody else.
const MIRRORS = ["https://ftp.nluug.nl/pub/graphics/blender/release", "https://mirror.clarkson.edu/blender/release"];

const blenderAt = async (root) => {
    for (const folder of blenderFolders(await read(`${root}/`)).slice(0, 3)) {
        const [version] = blenderBuilds(await read(`${root}/Blender${folder}/`));
        // A folder can open for a beta, weeks before the release it is for.
        if (version !== undefined) {
            const file = `blender-${version}-linux-x64.tar.xz`;
            const sha256 = checksumOf(await read(`${root}/Blender${folder}/blender-${version}.sha256`), file);
            return { version, url: `${root}/Blender${folder}/${file}`, sha256 };
        }
    }
    throw new Error(`${root} lists no finished build for Linux`);
};

/** Blender's newest release. Its makers' site turns some of GitHub's runners away (403); then every mirror has to name the same file. */
export const blender = async (makers = BLENDER, mirrors = MIRRORS) => {
    try {
        return await blenderAt(makers);
    } catch (error) {
        // Not on stdout, which is the list of what is due.
        console.error(`${error instanceof Error ? error.message : error}; asking its mirrors`);
    }
    const [first, ...others] = await Promise.all(mirrors.map(blenderAt));
    if (others.some(({ version, sha256 }) => version !== first.version || sha256 !== first.sha256)) {
        throw new Error("Blender's mirrors do not name the same file");
    }
    return first;
};

const github = (repository, asset) => async () => {
    const token = process.env.GITHUB_TOKEN;
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const release = await (await ask(`https://api.github.com/repos/${repository}/releases/latest`, headers)).json();
    const file = release.assets.find(({ name }) => asset.test(name));
    const sha256 = /^sha256:([\da-f]{64})$/u.exec(file?.digest ?? "")?.[1];
    if (sha256 === undefined) {
        throw new Error(`${repository} ${release.tag_name} has no ${asset} with a checksum`);
    }
    return { version: release.tag_name.replace(/^v/u, ""), url: file.browser_download_url, sha256 };
};

export const newest = {
    blender: () => blender(),
    "notepad++": github("notepad-plus-plus/notepad-plus-plus", /^npp\..*\.portable\.x64\.zip$/u),
    supertuxkart: github("supertuxkart/stk-code", /^SuperTuxKart-.*-linux-x86_64\.tar\.gz$/u),
};

/** Downloads a release to `file`, and throws unless it is the one its checksum names. */
export const download = async ({ url, sha256 }, file) => {
    const answer = await fetch(url, { headers: { "user-agent": "shots" }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!answer.ok) {
        throw new Error(`${url} answered ${answer.status}`);
    }
    const sum = createHash("sha256");
    const summed = new Transform({
        transform(chunk, _encoding, done) {
            sum.update(chunk);
            done(null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(answer.body), summed, createWriteStream(file));
    const got = sum.digest("hex");
    if (got !== sha256) {
        throw new Error(`${url} is not the file its makers name: ${got}, not ${sha256}`);
    }
};
