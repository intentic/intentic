import { extname } from "node:path";
import type { DecisionAnswers, DecisionQuestion } from "../engines/decision.js";
import { opt } from "../opt.js";
import { extOf, familyOf } from "./file-kinds.js";
import type { PlaceFolder } from "./folders.js";

// Each choice is independent of the folder's confidence. No answer supplies a path, encoder argument or filename.
const FORMATS = ["png", "jpeg", "webp", "avif"] as const;
type Format = (typeof FORMATS)[number];
const WIDTHS = ["512", "1024", "1200", "1920", "3840"] as const;
const SURE_CHANGE = 0.9;

export interface Changes {
    readonly naming?: "normalize" | "lowercase" | "kebab" | "dated";
    readonly format?: Format;
    readonly width?: number;
    readonly strip?: true;
}

const imageFormat = (ext: string): Format | undefined => (ext === "jpg" ? "jpeg" : FORMATS.find((format) => format === ext));
const dated = /^\d{4}-\d{2}-\d{2}\b/u;
const kebab = /^[\p{Ll}\p{N}]+(?:-[\p{Ll}\p{N}]+)+\.[a-z0-9]+$/u;

export interface Convention {
    readonly subject: string;
    readonly changes: Changes;
}

// The model matches a download to a folder's conventions. Asking for an unconstrained output format made d1
// repeat the input extension. Only offer changes evidenced by the destination, never by the downloaded file.
export const conventionOf = (name: string, folder: PlaceFolder): Convention | undefined => {
    const ext = extOf(name);
    const family = familyOf(ext);
    const line = folder.line ?? "";
    if (
        !family ||
        folder.asks === "published" ||
        /\b(?:originals?|unchanged|without changes|do not|never|avoid|except|don't|not|no (?!metadata|exif)\w+|keep as is)\b/iu.test(line)
    ) {
        return undefined;
    }
    const examples = folder.holds.filter((sample) => familyOf(extOf(sample)) === family);
    const repeated = examples.length >= 2;
    const style = (): Changes["naming"] => {
        if (/\b(?:date[- ]prefix|prefix with (?:the )?date|dated|yyyy-mm-dd)\b/iu.test(line)) {
            return "dated";
        }
        if (/\b(?:kebab(?:-case)?|hyphenated|dash-separated)\b/iu.test(line)) {
            return "kebab";
        }
        if (/\b(?:lowercase|lower case|małymi literami|kleinbuchstaben|minuscules|minúsculas)\b/iu.test(line)) {
            return "lowercase";
        }
        if (/\bnormaliz(?:e|ed)\s+(?:names|filenames|spacing)\b/iu.test(line)) {
            return "normalize";
        }
        if (repeated && examples.every((one) => dated.test(one))) {
            return "dated";
        }
        if (repeated && examples.every((one) => kebab.test(one))) {
            return "kebab";
        }
        return undefined;
    };
    const changes: Changes = { ...opt("naming", style()) };
    let picture: Changes = {};
    if (imageFormat(ext)) {
        const formats = new Set((line.toLowerCase().match(/\b(?:png|jpe?g|webp|avif)\b/gu) ?? []).map(imageFormat));
        if (formats.size === 0 && repeated) {
            for (const sample of examples) {
                formats.add(imageFormat(extOf(sample)));
            }
        }
        const format = formats.size === 1 ? [...formats][0] : undefined;
        const widths = [...line.replace(/\b4k\b/giu, "3840 px").matchAll(/\b(\d{3,4})\s*(?:px|pixels?)\b/giu)];
        const width =
            widths.length === 1 && !/\b(?:min|minimum|height|tall)\b|\d\s*[x×]\s*\d/iu.test(line)
                ? WIDTHS.find((value) => value === widths[0]?.[1])
                : undefined;
        const strip =
            /\b(?:(?:strip|remove|without|no) (?:image )?(?:metadata|exif)|bez metadanych|ohne metadaten|sans métadonnées|sin metadatos)\b/iu.test(
                line,
            );
        picture = {
            ...opt("format", format),
            ...opt("width", width === undefined ? undefined : Number(width)),
            ...(strip ? { strip: true } : {}),
        };
    }
    const proposed = { ...changes, ...picture };
    if (Object.keys(proposed).length === 0) {
        return undefined;
    }
    const subject = line.split(/[,;.]\s*/u)[0]?.trim() || folder.path;
    return { subject, changes: proposed };
};

const keys = ["naming", "format", "width", "metadata"] as const;
type Key = (typeof keys)[number];
const choiceOf = (changes: Changes, key: Key): string | undefined =>
    key === "metadata" ? (changes.strip ? "strip" : undefined) : changes[key]?.toString();

export const changeQuestions = (conventions: ReadonlyMap<string, Convention>): Record<string, DecisionQuestion> => {
    const questions: Record<string, DecisionQuestion> = {};
    for (const key of keys) {
        const groups = new Map<string, string[]>();
        for (const { subject, changes } of conventions.values()) {
            const value = choiceOf(changes, key);
            if (value !== undefined) {
                groups.set(value, [...(groups.get(value) ?? []), subject]);
            }
        }
        if (groups.size === 0) {
            continue;
        }
        const options: Record<string, string> = { keep: "Other, unrelated or ambiguous files. No change." };
        for (const [id, subjects] of groups) {
            options[id] = subjects.join(", ").slice(0, 120);
        }
        questions[key] = { optional: true, instructions: "Which group of downloads does the file belong to?", options };
    }
    return questions;
};

export const changesOf = (answers: DecisionAnswers, expected: Changes): Changes | undefined => {
    const sure = (key: Key): boolean => {
        const answer = answers[key];
        return answer !== undefined && answer.probability >= SURE_CHANGE && answer.probability <= 1 && answer.choice === choiceOf(expected, key);
    };
    const changes: Changes = {
        ...(sure("naming") ? opt("naming", expected.naming) : {}),
        ...(sure("format") ? opt("format", expected.format) : {}),
        ...(sure("width") ? opt("width", expected.width) : {}),
        ...(sure("metadata") ? { strip: true } : {}),
    };
    return Object.keys(changes).length === 0 ? undefined : changes;
};

const utcDayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

const stemOf = (stem: string, naming: Changes["naming"], at: number): string => {
    switch (naming) {
        case "normalize":
            return stem
                .normalize("NFC")
                .trim()
                .replace(/[\s_]+/gu, " ");
        case "lowercase":
            return stem.toLowerCase();
        case "kebab":
            return stem
                .normalize("NFC")
                .toLowerCase()
                .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
                .replace(/^-|-$/gu, "");
        case "dated":
            return dated.test(stem) ? stem : `${utcDayOf(at)}-${stem}`;
        default:
            return stem;
    }
};

export interface Reformat {
    readonly name: string;
    readonly image?: { readonly digest: string; readonly format: Format; readonly width?: number; readonly strip?: true };
}

export interface Picture {
    readonly format: Format;
    readonly width: number;
    readonly digest: string;
    readonly alpha: boolean;
    readonly metadata: boolean;
}

/** One plan for both the dry run and the landing. No upscaling or flattening transparency. */
export const planFor = (name: string, at: number, changes: Changes, picture?: Picture): Reformat | undefined => {
    const ext = extname(name);
    const stem = name.slice(0, -ext.length);
    const renamed = stemOf(stem, changes.naming, at) || stem;
    let suffix = changes.naming === "lowercase" || changes.naming === "kebab" ? ext.toLowerCase() : ext;
    let image: Reformat["image"];
    if (picture !== undefined) {
        const format = changes.format === "jpeg" && picture.alpha ? picture.format : (changes.format ?? picture.format);
        const width = changes.width !== undefined && changes.width < picture.width ? changes.width : undefined;
        const strip = picture.metadata ? changes.strip : undefined;
        if (format !== picture.format) {
            suffix = format === "jpeg" ? ".jpg" : `.${format}`;
        }
        if (format !== picture.format || width !== undefined || strip) {
            image = { format, digest: picture.digest, ...opt("width", width), ...opt("strip", strip) };
        }
    }
    const next = renamed.slice(0, 200 - suffix.length) + suffix;
    return name === next && image === undefined ? undefined : { name: next, ...opt("image", image) };
};
