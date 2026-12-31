import type { IntenticOsPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { formatDateTime } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// A TEST PAGE, drawn here and printed as a picture, so its words are in the reader's language and letters whatever fonts
// the printing itself has: which printer it is, the greys, thin lines and small type a tired one loses first, its colours
// where it has them, and an edge that shows what the paper cuts.

const DOTS_PER_MM = 150 / 25.4;
const A4 = { width: 210, height: 297 };

const GREYS = [`#000000`, `#333333`, `#666666`, `#999999`, `#cccccc`, `#eeeeee`];
const COLORS = [`#00ffff`, `#ff00ff`, `#ffff00`, `#ff0000`, `#00a000`, `#0000ff`];
/** In millimetres. */
const EDGE = 15;
const INSET = 30;
const HAIRLINE = 0.1;
const THIN_LINE = 0.25;
const LINE = 0.5;

/** The page as a PNG in base64. */
export const drawTestPage = async ({ name, color, papers }: IntenticOsPrinter): Promise<string> => {
    const paper = papers[0] ?? A4;
    const canvas = document.createElement(`canvas`);
    canvas.width = Math.round(paper.width * DOTS_PER_MM);
    canvas.height = Math.round(paper.height * DOTS_PER_MM);
    const page = canvas.getContext(`2d`);
    if (page === null) {
        throw new Error(`this window cannot draw the page`);
    }
    // From here on in the millimetres of an A4, which a smaller or a larger paper shrinks or stretches.
    const scale = Math.min(paper.width / A4.width, paper.height / A4.height);
    const sheet = { width: paper.width / scale, height: paper.height / scale };
    page.scale(DOTS_PER_MM * scale, DOTS_PER_MM * scale);
    page.fillStyle = `#ffffff`;
    page.fillRect(0, 0, sheet.width, sheet.height);

    const family = getComputedStyle(document.body).fontFamily || `sans-serif`;
    await document.fonts.ready;
    const width = sheet.width - INSET * 2;
    let down = INSET;
    const write = (text: string, size: number, weight: number, ink = `#000000`): void => {
        page.font = `${weight} ${size}px ${family}`;
        page.fillStyle = ink;
        page.textBaseline = `top`;
        // The last argument squeezes a long name onto its line.
        page.fillText(text, INSET, down, width);
        down += size * 1.5;
    };
    const swatches = (inks: readonly string[]): void => {
        const side = width / inks.length;
        for (const [at, ink] of inks.entries()) {
            page.fillStyle = ink;
            page.fillRect(INSET + side * at, down, side, side);
        }
        page.lineWidth = THIN_LINE;
        page.strokeRect(INSET, down, width, side);
        down += side + 8;
    };

    page.strokeStyle = `#000000`;
    page.lineWidth = LINE;
    page.strokeRect(EDGE, EDGE, sheet.width - EDGE * 2, sheet.height - EDGE * 2);

    write(t(`desktop.os.printers.test.title`), 11, 700);
    write(name, 6, 400);
    write(formatDateTime(Date.now()), 4, 400, `#404040`);
    down += 8;
    swatches(GREYS);
    if (color) {
        swatches(COLORS);
    }
    for (const line of [HAIRLINE, THIN_LINE, LINE]) {
        page.lineWidth = line;
        page.beginPath();
        page.moveTo(INSET, down);
        page.lineTo(INSET + width, down);
        page.stroke();
        down += 3;
    }
    down += 3;
    for (const size of [5, 3.5, 2.5]) {
        write(t(`desktop.os.printers.test.reads`), size, 400);
    }
    return canvas.toDataURL(`image/png`).replace(/^data:image\/png;base64,/, ``);
};
