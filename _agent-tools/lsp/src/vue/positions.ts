import type { Diagnostic } from "../report.js";
import type { CodeMapping, SourceMapper, VueCodegen } from "./codegen.js";

// From where the checker saw an error (a position in the code generated for a component) to where vue-tsc would report it
// in the component, or nowhere: the generated code raises errors of its own that vue-tsc drops, by range and by code.
// Volar's reading of its map (@volar/typescript transform.js) on Volar's own map: the first mapping that lets this error
// through and holds it names the place. Volar knows where an error ends and the checker says only where it starts, so one
// that holds its first character is taken to hold it: what else begins there is a mark of zero width around a whole
// attribute, for errors about all of it. A `@vue-expect-error` counts the errors it lets nothing of through, and its own
// "unused" error comes after them, so a file's errors are read in the order they stand in the code.

// What the checker adds to an error at a place it knows only in the generated code, which is no longer so once it is moved.
const UNMOVED = /\n\s+This location is in virtual code produced by the content mapper[^\n]*/gu;

const NEW_LINE = /\r\n|[\n\r\u2028\u2029]/gu;

const lineStartsOf = (text: string): number[] => [0, ...[...text.matchAll(NEW_LINE)].map((match) => match.index + match[0].length)];

const placeOf = (starts: readonly number[], offset: number): { line: number; column: number } => {
    let line = starts.findLastIndex((start) => start <= offset);
    line = line === -1 ? 0 : line;
    return { line: line + 1, column: offset - (starts[line] ?? 0) + 1 };
};

const reports = ({ data: { verification } }: CodeMapping, code: number): boolean =>
    typeof verification === "object" ? (verification.shouldReport?.("ts", String(code)) ?? true) : verification === true;

const holds = ({ generatedOffsets, generatedLengths, lengths }: CodeMapping, offset: number): boolean =>
    generatedOffsets.some((start, i) => offset >= start && offset < start + ((generatedLengths ?? lengths)[i] ?? 0));

const sourceOffsetOf = (mapper: SourceMapper, offset: number, code: number): number | undefined => {
    let mark: number | undefined;
    for (const [source, mapping] of mapper.toSourceLocation(offset)) {
        if (!reports(mapping, code)) {
            continue;
        }
        if (holds(mapping, offset)) {
            return source;
        }
        mark ??= source;
    }
    return mark;
};

/** `diagnostics` of one component, moved to where they stand in it; the ones vue-tsc keeps to itself are left out. */
export const inComponent = (codegen: VueCodegen, file: string, content: string, diagnostics: readonly Diagnostic[]): Diagnostic[] => {
    const { text, mapper } = codegen.generate(file, content);
    const map = mapper();
    const generated = lineStartsOf(text);
    const original = lineStartsOf(content);
    return diagnostics
        .map((d) => ({ d, offset: (generated[d.line - 1] ?? 0) + d.column - 1 }))
        .toSorted((a, b) => a.offset - b.offset)
        .flatMap(({ d, offset }) => {
            const source = sourceOffsetOf(map, offset, d.code);
            return source === undefined ? [] : [{ ...d, ...placeOf(original, source), message: d.message.replaceAll(UNMOVED, "") }];
        });
};
