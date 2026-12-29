export const sampleCsv = `Location,Season,Rentals,Revenue
Harbor,Spring,318,7314
Park,Spring,240,5520
Station,Spring,205,4715
Market,Spring,162,3726
Museum,Spring,120,2760
Pier,Spring,86,1978
Harbor,Summer,420,9660
Park,Summer,347,7981
Station,Summer,278,6394
Market,Summer,239,5497
Museum,Summer,174,4002
Pier,Summer,96,2208`;

export interface Sheet {
    headers: string[];
    rows: string[][];
    measures: number[];
}

function numeric(cell: string): number | undefined {
    const value = cell.trim().replace(/^[$€£]/u, "");
    if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value)) {
        return undefined;
    }
    const parsed = Number(value.replaceAll(",", ""));
    return Number.isFinite(parsed) ? parsed : undefined;
}

// A delimiter inside a quoted field is data, including on the header line.
function delimiterOf(source: string): string {
    let quoted = false;
    for (const char of source.trimStart()) {
        if (char === '"') {
            quoted = !quoted;
        }
        if (!quoted && [",", ";", "\t"].includes(char)) {
            return char;
        }
        if (!quoted && /[\r\n]/u.test(char)) {
            break;
        }
    }
    return ",";
}

export function readSheet(input: string): Sheet {
    const source = input.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
    if (source.includes("\0")) {
        throw new Error("Choose a UTF-8 CSV file.");
    }
    const delimiter = delimiterOf(source);
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    let closed = false;
    for (let i = 0; i <= source.length; i++) {
        const c = source[i] ?? "\n";
        if (quoted) {
            if (c !== '"') {
                field += c;
            } else if (source[i + 1] === '"') {
                field += c;
                i++;
            } else {
                quoted = false;
                closed = true;
            }
        } else if (c === delimiter || c === "\n") {
            row.push(field.trim());
            field = "";
            closed = false;
            if (c === "\n") {
                if (row.some(Boolean)) {
                    rows.push(row);
                }
                row = [];
            }
        } else if (c === '"' && !field && !closed) {
            quoted = true;
        } else if (c === '"' || (closed && c.trim())) {
            throw new Error("Check the quotation marks in the CSV.");
        } else {
            field += c;
        }
    }
    if (quoted) {
        throw new Error("A quoted field has no closing quote.");
    }
    const headers = rows.shift();
    if (!headers || !rows.length) {
        throw new Error("Include column names and at least one row of data.");
    }
    if (rows.some((cells) => cells.length !== headers.length)) {
        throw new Error("Each row needs the same number of columns as the header.");
    }
    const measures: number[] = [];
    const used = new Set<string>();
    headers.forEach((value, i) => {
        const base = value || `Column ${i + 1}`;
        let name = base;
        let copy = 2;
        while (used.has(name)) {
            name = `${base} (${copy++})`;
        }
        used.add(name);
        headers[i] = name;
        const cells = rows.map((values) => values[i]!).filter(Boolean);
        if (cells.length && cells.every((cell) => numeric(cell) !== undefined)) {
            measures.push(i);
        }
    });
    return { headers, rows, measures };
}

export function summarize(sheet: Sheet, group: number, measure: number) {
    const totals = new Map<string, number>();
    for (const row of sheet.rows) {
        const category = row[group] || "(blank)";
        const value = measure === -1 ? 1 : (numeric(row[measure]!) ?? 0);
        const sum = (totals.get(category) ?? 0) + value;
        if (!Number.isFinite(sum)) {
            throw new Error("These numbers are too large to add.");
        }
        totals.set(category, sum);
    }
    return Array.from(totals, ([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}
