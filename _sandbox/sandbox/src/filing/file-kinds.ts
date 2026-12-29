import { extname } from "node:path";

// WHAT A NAME SAYS A FILE IS, enough to tell a folder of somebody's papers from a folder of code, and an installer from
// both. By name only: a folder is read by listing it.

/** A name's extension in lower case, without the dot; "" for none. */
export const extOf = (name: string): string => extname(name).slice(1).toLowerCase();

const FAMILIES: Readonly<Record<string, readonly string[]>> = {
    document: ["pdf", "doc", "docx", "odt", "rtf", "pages", "djvu", "ps", "eml", "msg"],
    book: ["epub", "mobi", "azw3", "fb2"],
    sheet: ["xls", "xlsx", "ods", "csv", "tsv", "numbers", "parquet"],
    slides: ["ppt", "pptx", "odp", "key"],
    image: ["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tif", "tiff", "bmp", "svg", "ico", "raw", "cr2", "nef", "dng"],
    design: ["fig", "sketch", "xd", "psd", "ai", "indd", "afdesign", "afphoto", "xcf"],
    audio: ["mp3", "wav", "flac", "aif", "aiff", "ogg", "m4a", "opus", "mid", "midi"],
    video: ["mp4", "mov", "mkv", "webm", "avi", "m4v"],
    font: ["woff", "woff2", "ttf", "otf"],
    model: ["stl", "obj", "3mf", "step", "stp", "blend", "fbx", "glb", "gltf", "dwg", "dxf", "gcode"],
    archive: ["zip", "7z", "rar", "tar", "gz", "xz", "bz2", "zst"],
    calendar: ["ics", "vcf", "gpx", "kml"],
    text: ["md", "txt"],
};
const FAMILY_OF: ReadonlyMap<string, string> = new Map(Object.entries(FAMILIES).flatMap(([family, exts]) => exts.map((ext) => [ext, family] as const)));

/** The kind a file's extension belongs to; undefined for code, and for one no table knows. */
export const familyOf = (ext: string): string | undefined => FAMILY_OF.get(ext);

const CODE: ReadonlySet<string> = new Set(
    "ts tsx js jsx mjs cjs mts cts vue svelte astro py pyi rs go java kt kts scala c h cc cpp hpp cs m mm swift rb php lua pl zig dart ex exs erl hs clj r jl sql css scss sass less html htm sh bash zsh fish toml yaml yml lock json jsonc json5 xml proto graphql gradle cmake mk tf hcl nix snap map d wasm o so a dll pdb class jsonl log".split(" "),
);
export const isCode = (ext: string): boolean => CODE.has(ext);

// A program somebody runs once, or a disk to start a machine from. Never judged: what one is called is what it would like
// to be taken for, and it belongs in no folder of papers.
const PROGRAMS: ReadonlySet<string> = new Set(
    "exe msi msix appx dmg pkg mpkg deb rpm appimage flatpak flatpakref snap apk aab xapk ipa iso img vhd vhdx jar bat cmd com scr ps1 vbs reg sh run bin crx xpi vsix".split(" "),
);
export const isProgram = (name: string): boolean => PROGRAMS.has(extOf(name));
