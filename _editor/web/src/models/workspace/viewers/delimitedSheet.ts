// Delimited text (csv/tsv) as the cells of a sheet, for every place that draws one: a table looked at, and two compared.

export interface Sheet {
    readonly name: string;
    // Row 0 is the header wherever the source has one; the diff treats it as a row, the view draws it as one.
    readonly rows: readonly (readonly string[])[];
}

const DELIMITERS = [`,`, `\t`, `;`, `|`] as const;

// The delimiter that appears most on the first line, outside quotes; a comma when nothing does.
const sniffDelimiter = (text: string): string => {
    const line = text.slice(0, text.indexOf(`\n`) === -1 ? undefined : text.indexOf(`\n`));
    let best: string = `,`;
    let bestCount = 0;
    for (const candidate of DELIMITERS) {
        let count = 0;
        let quoted = false;
        for (const char of line) {
            if (char === `"`) {
                quoted = !quoted;
            } else if (char === candidate && !quoted) {
                count++;
            }
        }
        if (count > bestCount) {
            best = candidate;
            bestCount = count;
        }
    }
    return best;
};

/** Delimited text (csv/tsv, quotes per RFC 4180) as one sheet named after the file. */
export const sheetOfDelimited = (text: string, name: string): Sheet => {
    const delimiter = sniffDelimiter(text);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = ``;
    let quoted = false;
    const source = text.replace(/\r\n/g, `\n`);
    for (let index = 0; index < source.length; index++) {
        const char = source[index]!;
        if (quoted) {
            if (char === `"`) {
                if (source[index + 1] === `"`) {
                    cell += `"`;
                    index++;
                } else {
                    quoted = false;
                }
            } else {
                cell += char;
            }
            continue;
        }
        if (char === `"`) {
            quoted = true;
        } else if (char === delimiter) {
            row.push(cell);
            cell = ``;
        } else if (char === `\n`) {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = ``;
        } else {
            cell += char;
        }
    }
    if (cell !== `` || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return { name, rows: rows.filter((cells) => cells.some((value) => value !== ``)) };
};
