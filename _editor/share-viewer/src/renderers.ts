import type { ShikiLang } from "@intentic/code-read/langs";

// Which view a shared file opens in, by its media type and then its name: a sandbox names the type, but a type it
// could only guess (`application/octet-stream`, or none) falls back to the extension.

export type RendererKind = `pdf` | `image` | `video` | `audio` | `markdown` | `html` | `text` | `download`;

// What every browser this page targets draws from bytes. HEIC and TIFF are left out: most cannot.
const IMAGE_TYPES: ReadonlySet<string> = new Set([
    `image/png`,
    `image/jpeg`,
    `image/gif`,
    `image/webp`,
    `image/avif`,
    `image/bmp`,
    `image/svg+xml`,
    `image/x-icon`,
    `image/vnd.microsoft.icon`,
]);
const VIDEO_TYPES: ReadonlySet<string> = new Set([`video/mp4`, `video/webm`, `video/ogg`, `video/quicktime`]);
const AUDIO_TYPES: ReadonlySet<string> = new Set([
    `audio/mpeg`,
    `audio/mp3`,
    `audio/mp4`,
    `audio/aac`,
    `audio/ogg`,
    `audio/opus`,
    `audio/wav`,
    `audio/x-wav`,
    `audio/webm`,
    `audio/flac`,
    `audio/x-flac`,
    `audio/x-m4a`,
]);
// Application types that are text a person reads.
const TEXT_APPLICATION_TYPES: ReadonlySet<string> = new Set([
    `application/json`,
    `application/ld+json`,
    `application/xml`,
    `application/javascript`,
    `application/x-javascript`,
    `application/typescript`,
    `application/x-sh`,
    `application/x-yaml`,
    `application/yaml`,
    `application/toml`,
    `application/sql`,
    `application/graphql`,
    `application/x-ndjson`,
]);

const BY_EXTENSION: ReadonlyMap<string, RendererKind> = new Map([
    [`pdf`, `pdf`],
    ...[`png`, `jpg`, `jpeg`, `gif`, `webp`, `avif`, `bmp`, `svg`, `ico`].map((ext) => [ext, `image`] as const),
    ...[`mp4`, `m4v`, `webm`, `mov`, `ogv`].map((ext) => [ext, `video`] as const),
    ...[`mp3`, `m4a`, `aac`, `ogg`, `oga`, `opus`, `wav`, `flac`].map((ext) => [ext, `audio`] as const),
    [`md`, `markdown`],
    [`markdown`, `markdown`],
    [`mdx`, `markdown`],
    [`html`, `html`],
    [`htm`, `html`],
    [`xhtml`, `html`],
    ...[`txt`, `log`, `csv`, `tsv`, `text`, `env`, `gitignore`, `lock`].map((ext) => [ext, `text`] as const),
]);

// Text past this draws as a download instead: a highlighter over megabytes freezes a phone.
export const TEXT_VIEW_MAX_BYTES = 2 * 2 ** 20;

const extensionOf = (path: string): string => {
    const name = path.slice(path.lastIndexOf(`/`) + 1).toLowerCase();
    const dot = name.lastIndexOf(`.`);
    return dot <= 0 ? (name.startsWith(`.`) ? name.slice(1) : ``) : name.slice(dot + 1);
};

const baseType = (type: string): string => type.split(`;`)[0]!.trim().toLowerCase();

const byType = (type: string): RendererKind | undefined => {
    if (type === `application/pdf`) {
        return `pdf`;
    }
    if (IMAGE_TYPES.has(type)) {
        return `image`;
    }
    if (VIDEO_TYPES.has(type)) {
        return `video`;
    }
    if (AUDIO_TYPES.has(type)) {
        return `audio`;
    }
    if (type === `text/markdown` || type === `text/x-markdown`) {
        return `markdown`;
    }
    if (type === `text/html` || type === `application/xhtml+xml`) {
        return `html`;
    }
    if (type.startsWith(`text/`) || TEXT_APPLICATION_TYPES.has(type) || type.endsWith(`+json`) || type.endsWith(`+xml`)) {
        return `text`;
    }
    return undefined;
};

export const rendererFor = (file: { readonly path: string; readonly type: string; readonly size: number }): RendererKind => {
    const type = baseType(file.type);
    const ext = extensionOf(file.path);
    // A named type wins, except where the name is more specific than a generic text type (`notes.md` as text/plain).
    const kind = byType(type);
    const named = BY_EXTENSION.get(ext) ?? (langFor(file.path) === undefined ? undefined : `text`);
    const chosen = kind === undefined || (kind === `text` && named !== undefined && named !== `text` && type === `text/plain`) ? named : kind;
    if ((chosen === `text` || chosen === `markdown`) && file.size > TEXT_VIEW_MAX_BYTES) {
        return `download`;
    }
    return chosen ?? `download`;
};

const LANG_BY_EXTENSION: ReadonlyMap<string, ShikiLang> = new Map([
    [`sh`, `bash`],
    [`bash`, `bash`],
    [`zsh`, `bash`],
    [`ps1`, `powershell`],
    [`ts`, `typescript`],
    [`mts`, `typescript`],
    [`cts`, `typescript`],
    [`tsx`, `tsx`],
    [`js`, `javascript`],
    [`mjs`, `javascript`],
    [`cjs`, `javascript`],
    [`jsx`, `jsx`],
    [`json`, `json`],
    [`jsonc`, `json`],
    [`yaml`, `yaml`],
    [`yml`, `yaml`],
    [`css`, `css`],
    [`scss`, `scss`],
    [`less`, `less`],
    [`py`, `python`],
    [`go`, `go`],
    [`rs`, `rust`],
    [`java`, `java`],
    [`c`, `c`],
    [`h`, `c`],
    [`cpp`, `cpp`],
    [`cc`, `cpp`],
    [`hpp`, `cpp`],
    [`cs`, `csharp`],
    [`sql`, `sql`],
    [`toml`, `toml`],
    [`xml`, `xml`],
    [`ini`, `ini`],
    [`env`, `dotenv`],
    [`gitignore`, `gitignore`],
    [`prisma`, `prisma`],
    [`graphql`, `graphql`],
    [`gql`, `graphql`],
    [`vue`, `vue`],
    [`svelte`, `svelte`],
    [`astro`, `astro`],
    [`php`, `php`],
    [`rb`, `ruby`],
    [`kt`, `kotlin`],
    [`swift`, `swift`],
    [`diff`, `diff`],
    [`patch`, `diff`],
    [`log`, `log`],
]);

// The grammar a text file is coloured with, by its name; undefined draws it plain.
export const langFor = (path: string): ShikiLang | undefined => {
    const name = path.slice(path.lastIndexOf(`/`) + 1).toLowerCase();
    if (name === `dockerfile` || name.endsWith(`.dockerfile`)) {
        return `docker`;
    }
    if (name === `makefile`) {
        return `make`;
    }
    return LANG_BY_EXTENSION.get(extensionOf(path));
};

// The file name a path ends in, which Download saves under.
export const fileName = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);
