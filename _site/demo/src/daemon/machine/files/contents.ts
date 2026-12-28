// WHAT THE DEMO COMPUTERS' FILES HOLD (homes.ts): built in code rather than shipped, so the demo stays small and what a
// document says is read in a diff. A picture is drawn the first time it is looked at.

const latin1 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
const escaped = (text: string): string => text.replaceAll(/[\\()]/gu, `\\$&`);

/** One A4 page: a heading over lines of text. */
export const pdfOf = (heading: string, lines: readonly string[]): Uint8Array<ArrayBuffer> => {
    const words = [
        `BT /F2 20 Tf 64 760 Td (${escaped(heading)}) Tj ET`,
        `BT /F1 11 Tf 64 724 Td 18 TL ${lines.map((line) => `(${escaped(line)}) Tj T*`).join(` `)} ET`,
    ].join(`\n`);
    const objects = [
        `<< /Type /Catalog /Pages 2 0 R >>`,
        `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
        `<< /Length ${words.length} >>\nstream\n${words}\nendstream`,
        `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`,
        `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`,
    ];
    let body = `%PDF-1.4\n`;
    const offsets = objects.map((object, index) => {
        const at = body.length;
        body += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return at;
    });
    const table = offsets.map((at) => `${String(at).padStart(10, `0`)} 00000 n \n`).join(``);
    return latin1(
        `${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
    );
};

type Paint = (context: OffscreenCanvasRenderingContext2D, width: number, height: number) => void;

const encoded = async (paint: Paint, width: number, height: number, type: string): Promise<Uint8Array<ArrayBuffer>> => {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext(`2d`);
    if (context !== null) {
        paint(context, width, height);
    }
    return new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.86 })).arrayBuffer());
};

/** A jug on a table, in the glaze it is sold in. */
export const productShot = (glaze: string, wall: string) => (): Promise<Uint8Array<ArrayBuffer>> =>
    encoded(
        (context, width, height) => {
            const light = context.createLinearGradient(0, 0, width, height);
            light.addColorStop(0, wall);
            light.addColorStop(1, `#8f8578`);
            context.fillStyle = light;
            context.fillRect(0, 0, width, height);
            context.fillStyle = `#b9a58a`;
            context.fillRect(0, height * 0.72, width, height * 0.28);
            context.fillStyle = `rgba(40, 30, 20, 0.28)`;
            context.beginPath();
            context.ellipse(width * 0.54, height * 0.82, width * 0.2, height * 0.035, 0, 0, Math.PI * 2);
            context.fill();
            context.strokeStyle = glaze;
            context.lineWidth = width * 0.028;
            context.beginPath();
            context.ellipse(width * 0.63, height * 0.52, width * 0.08, height * 0.13, 0, -Math.PI / 2, Math.PI / 2);
            context.stroke();
            const body = context.createLinearGradient(width * 0.36, 0, width * 0.64, 0);
            body.addColorStop(0, `#ffffff`);
            body.addColorStop(0.3, glaze);
            body.addColorStop(1, `#20252d`);
            context.fillStyle = body;
            context.beginPath();
            context.moveTo(width * 0.43, height * 0.26);
            context.bezierCurveTo(width * 0.43, height * 0.42, width * 0.34, height * 0.5, width * 0.36, height * 0.66);
            context.quadraticCurveTo(width * 0.38, height * 0.82, width * 0.5, height * 0.82);
            context.quadraticCurveTo(width * 0.62, height * 0.82, width * 0.64, height * 0.66);
            context.bezierCurveTo(width * 0.66, height * 0.5, width * 0.57, height * 0.42, width * 0.57, height * 0.26);
            context.closePath();
            context.fill();
        },
        1200,
        900,
        `image/jpeg`,
    );

/** A window as a screenshot caught it: its title and the lines in it. */
export const screenshot = (title: string, lines: readonly string[]) => (): Promise<Uint8Array<ArrayBuffer>> =>
    encoded(
        (context, width, height) => {
            context.fillStyle = `#0f3b57`;
            context.fillRect(0, 0, width, height);
            context.fillStyle = `#ffffff`;
            context.fillRect(80, 60, width - 160, height - 120);
            context.fillStyle = `#e8eaed`;
            context.fillRect(80, 60, width - 160, 44);
            context.fillStyle = `#30343a`;
            context.font = `600 18px system-ui, sans-serif`;
            context.fillText(title, 104, 88);
            context.font = `20px system-ui, sans-serif`;
            for (const [index, line] of lines.entries()) {
                context.fillText(line, 120, 160 + index * 38);
            }
        },
        1280,
        720,
        `image/png`,
    );
