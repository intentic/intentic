import type { S2sFileFrame } from "@intentic/sandbox-contract/schemas/s2s";
import { HANDOVER_DOCX } from "../../fixture/document";
import { mediaBytes, walkthroughFrame } from "../workspace/walkthrough";

// WHAT THE DEMO'S MESSAGES CARRY, by file name: spreadsheets as text, logos as markup, a chart's own PNG, a page to open
// in the conversation, and the kinds a person looks at rather than downloads (JSON, notes in markdown, a Word document,
// an invoice as a PDF). A picture of the checkout and a recording of it are drawn by this browser when first asked for,
// as the rest of the demo's media is, so neither is shipped.

// The page the research sandbox sent with its figures: churn week by week, a tier at a time, in the theme of whoever
// opens it. Drawn in the conversation once the reader opens it (the editor's MessagePage), sealed like any page there.
const CHURN_DASHBOARD = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Churn by week</title>
<style>
  body { font: 13px/1.5 var(--font-sans); color: var(--foreground); }
  h1 { margin: 0 0 2px; font-size: 15px; }
  p { margin: 0 0 12px; color: var(--muted-foreground); }
  .tiers { display: flex; gap: 4px; margin-bottom: 14px; }
  .tiers button { padding: 4px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--card); color: var(--foreground); font: inherit; cursor: pointer; }
  .tiers button[aria-pressed="true"] { border-color: var(--primary); background: var(--primary); color: var(--primary-foreground); }
  .weeks { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; align-items: end; height: 120px; }
  .week { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; height: 100%; }
  .bar { width: 100%; border-radius: 6px 6px 2px 2px; background: var(--chart-1); transition: height 0.2s; }
  .week:nth-child(2) .bar { background: var(--chart-4); }
  .week span { font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
  a { color: var(--accent); }
</style>
</head>
<body>
<h1>Churn by week, October</h1>
<p>Share of each tier's customers who cancelled. <a href="https://research.example.com/churn-method">How it is counted</a></p>
<div class="tiers" id="tiers"></div>
<div class="weeks" id="weeks"></div>
<script>
  const data = { Starter: [1.5, 1.8, 1.7, 1.6], Pro: [1.4, 4.9, 1.8, 1.4], Team: [0.8, 0.7, 0.7, 0.7] };
  const tiers = document.getElementById("tiers"), weeks = document.getElementById("weeks");
  const draw = (tier) => {
    tiers.innerHTML = "";
    for (const name of Object.keys(data)) {
      const pick = document.createElement("button");
      pick.textContent = name;
      pick.setAttribute("aria-pressed", String(name === tier));
      pick.onclick = () => draw(name);
      tiers.append(pick);
    }
    weeks.innerHTML = data[tier].map((rate, week) => '<div class="week"><span>' + rate.toFixed(1) + '%</span><div class="bar" style="height:' + rate * 18 + 'px"></div><span>week ' + (week + 1) + '</span></div>').join("");
  };
  draw("Pro");
</script>
</body>
</html>
`;

// The design tokens the laptop's checkout header uses: nested enough to be worth opening whole.
const HEADER_TOKENS = JSON.stringify(
    {
        name: `checkout-header`,
        version: `1.4.0`,
        color: {
            light: { ground: `#fafaf9`, ink: `#1c1917`, accent: `#b9995f`, rule: `#e7e5e4` },
            dark: { ground: `#12100c`, ink: `#efe6d6`, accent: `#d8b878`, rule: `#2b2418` },
        },
        space: { inline: 24, block: 14, gap: 12 },
        type: { family: `Public Sans`, size: 15, weight: 600, tracking: `-0.01em` },
        logo: { light: `logo.svg`, dark: `logo-dark.svg`, height: 28 },
        steps: [`basket`, `shipping`, `payment`, `done`],
        breakpoints: { compact: 480, regular: 768, wide: 1180 },
    },
    undefined,
    2,
);

const HEADER_NOTES = `# Checkout header

What changed, and what is left to decide.

- The logo follows the look: \`logo.svg\` on paper, \`logo-dark.svg\` at night
- Steps are words, not dots: **basket**, **shipping**, **payment**, **done**
- Below 480px only the current step is named

## Still open

1. Whether the basket total stays in the header past payment
2. The German step names wrap at 360px

| Width | Header | Steps |
|---|---:|---|
| 360 | 52px | current only |
| 768 | 60px | all four |
| 1180 | 64px | all four, centred |
`;

// One page of plain lines as a PDF, its table of offsets counted here, so the viewer has a real document to draw.
const pdfOf = (title: string, lines: readonly string[]): string => {
    const escaped = (words: string): string => words.replace(/[\\()]/gu, (char) => `\\${char}`);
    const drawn = [`BT /F1 20 Tf 56 770 Td (${escaped(title)}) Tj ET`, ...lines.map((line, at) => `BT /F1 11 Tf 56 ${732 - at * 20} Td (${escaped(line)}) Tj ET`)].join(`\n`);
    const objects = [
        `<< /Type /Catalog /Pages 2 0 R >>`,
        `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
        `<< /Length ${drawn.length} >>\nstream\n${drawn}\nendstream`,
        `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
    ];
    let body = `%PDF-1.4\n`;
    const offsets = objects.map((object, at) => {
        const start = body.length;
        body += `${at + 1} 0 obj\n${object}\nendobj\n`;
        return start;
    });
    const table = offsets.map((start) => `${String(start).padStart(10, `0`)} 00000 n \n`).join(``);
    return `${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF`;
};
/** A PDF of the demo's own, for whatever else hands one over. */
export const INVOICE_PDF = new TextEncoder().encode(
    pdfOf(`Invoice INV-2041`, [`Acme Shop`, `Card processing, November`, `EUR 41.20`, ``, `Paid 2 Dec by card ending 4242.`]),
);
const INVOICES = pdfOf(`Invoices, October`, [
    `INV-2210   Northwind Trading        EUR 4,180.00   paid 14 Oct`,
    `INV-2211   Harbour Coffee           EUR   612.50   paid 16 Oct`,
    `INV-2212   Linden & Co              EUR 1,940.00   refund open`,
    `INV-2213   Acme Shop                EUR   238.00   refund open`,
    `INV-2214   Studio Vela              EUR 2,075.00   paid 29 Oct`,
    ``,
    `Total billed EUR 9,045.50, two refunds open (EUR 2,178.00).`,
]);

const TIER_ROWS = [`Starter`, `Pro`, `Team`, `Business`, `Enterprise`].flatMap((tier, at) =>
    [1, 2, 3, 4].map((week) => `${tier},${week},${1840 - at * 380 - week * 9},${6 + at + ((week * 7) % 5)},${(1.4 + ((at * 3 + week) % 7) * 0.45).toFixed(1)}%`),
);

// What each file is, for its download and its preview.
export const fromBase64 = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const FILES = new Map<string, { readonly type: string; readonly body: string | Uint8Array<ArrayBuffer> }>([
    [`churn-october.csv`, { type: `text/csv`, body: `tier,week,customers,churned,rate\n${TIER_ROWS.join(`\n`)}\n` }],
    [`churn-by-tier.csv`, { type: `text/csv`, body: `tier,september,october,change\nstarter,6.1%,6.6%,+0.5\npro,5.8%,9.5%,+3.7\nteam,3.0%,2.9%,-0.1\n` }],
    [`cohorts.png`, { type: `image/png`, body: fromBase64(`iVBORw0KGgoAAAANSUhEUgAAAeAAAAEsBAMAAADp0H1pAAAAGFBMVEX6+PPV0sy5mV+dmZN5cGPEXD5kXFNLRDzNtBFRAAAEkElEQVR42u3dwW/aSBTH8Tey5blOhQXX1Wr/ACNHcDXCyl73sHsfROReQUT9+/vGJGl3VWNrKdQevr9UDpBX6EcePG9QNREhhBBCCCGE/PTYZvdx818/OLx9n/3ob73/sJggWBaXwXIJfJgi2NrtvHHy7O3qpIKD3YYb8tosnJX10Urzp5w+F1qoj4U6rdb7enwtv0wRPLdum1Rp8WSLRQt24Yackn1RyiG3abGWkzkE8CnxWqfVel+Px0me4WZnW2Z7ss+3wpfeOvqNPDv73cPnOj1+/JniGZYu8GHnxdRRgnV4ZkUZSMfkHXxMqqdCvLWZDul2pK/DY1qn1Xr/fJwoWC9ApvHBud6/g18bsU7WJ2uaFpx8WYfHtE6r9X57bOKao+ftMXXzQVPV9GOO52/fWpPIwYQQQgi5YWrAgAEDBgwYMGDAgAEDBgwYMGDAvza5/nvndbEq0gcBb0wR/ouN9+WDgL1+LUV2vnqYM+ylrF0+c4/yHt4q2FQyy91jgAvFOh3WlfcPMqSTQod1lRSPAs63UuW1S2VV0HgABgx4xPmnM38BBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBjx68LwuJK9d16Yz8YHD73TaGd+16Ux84KW0+7B0bToTH7isnSw+d246EyHYVOe9lH686Ux8YNfupNS56Ux84E17hjs3nYkPrFPSpU1naDwAAwY8EvDvnfkNMOBRgsPCL62la+EXHzgs/MrQQZUPAg4LP+2SuxZ+8YHDwk/BXQu/CMG6LAjroI6FX3zgnoVffOCw8NOLVtfCLz5wWPjptNS18JsU2Bwk6f5oNcLGIz2ES9IV+3lPDbz0spHiiv28JwbWkyv7q/bznhg41clmZ6rrZtgpgef16foZdlrTkpdl90erUYJ1hnXXzbARNR6AxwzWHkpWco8eaiRg7aHSldyjhxoJWHsoyeS6TymmBA49lIKv+5RiSuDQQyn4Hj3UOMChhwrgO/RQY5mW2jN8jx5qNOBKwffooSbReAAGDHis4PtTAAMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDLgT/J90v/wfv7SqG/z3R031f8BTTiWEEEIImWj88Kq+0vWQZzL1ZkBV0lYlIwdviwHPlLp8QFWude3u9TcAZ/q8+9oNqOoDb6pQVa8uFmXOJLXLni6f542Yqq7W1a3AJ+OvB5sigBO3uDxY925pKttznvWl9q681Rm2chA/oMr3ve92WhUKL5dtX2pve4arvlRzkyGdir52L/ityvc918z2g41kXlwfWIf0803A2SefuXX7C8KGVF3MTDKtSnuGdObyTRjSs76LVu5K+/PBpnbmZdUHfqvaXn6upaSfXlam56Kl01IeLlpVz9tja+oqncLSNxk07WQSTYY1FhGBCSGEEEIIIYQQQgghhBBCCCGjyFdAV1NrAmdx4gAAAABJRU5ErkJggg==`) }],
    [`logo.svg`, { type: `image/svg+xml`, body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#b9995f"/></svg>\n` }],
    [`logo-dark.svg`, { type: `image/svg+xml`, body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#2b2418"/></svg>\n` }],
    [`invoices-october.pdf`, { type: `application/pdf`, body: INVOICES }],
    [`churn-dashboard.html`, { type: `text/html`, body: CHURN_DASHBOARD }],
    [`header-tokens.json`, { type: `application/json`, body: HEADER_TOKENS }],
    [`header-notes.md`, { type: `text/markdown`, body: HEADER_NOTES }],
    [`handover.docx`, { type: `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, body: HANDOVER_DOCX }],
]);
const encoded = (body: string | Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => (body instanceof Uint8Array ? body : new TextEncoder().encode(body));

// THE CHECKOUT'S HEADER AS A PICTURE, painted on a canvas: the page's own bar over an order summary, at a laptop's shape and
// its screen's two pixels to one.
const HEADER_SHOT = `checkout-header.png`;
const HEADER_SHOT_SIZE = 96_000;
const HEADER_SHOT_SCALE = 2;
const paintHeader = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const canvas = new OffscreenCanvas(1280 * HEADER_SHOT_SCALE, 800 * HEADER_SHOT_SCALE);
    const context = canvas.getContext(`2d`);
    if (context === null) {
        return new Uint8Array();
    }
    context.scale(HEADER_SHOT_SCALE, HEADER_SHOT_SCALE);
    const box = (fill: string, x: number, y: number, width: number, height: number, radius = 0): void => {
        context.fillStyle = fill;
        context.beginPath();
        context.roundRect(x, y, width, height, radius);
        context.fill();
    };
    const words = (text: string, x: number, y: number, font: string, fill: string): void => {
        context.font = `${font} system-ui, sans-serif`;
        context.fillStyle = fill;
        context.fillText(text, x, y);
    };
    box(`#f4efe6`, 0, 0, 1280, 800);
    box(`#12100c`, 0, 0, 1280, 104);
    box(`#d8b878`, 56, 32, 40, 40, 20);
    words(`Acme Shop`, 114, 61, `600 24px`, `#efe6d6`);
    [`Basket`, `Shipping`, `Payment`, `Done`].forEach((step, at) => words(step, 660 + at * 140, 60, at === 2 ? `600 20px` : `400 20px`, at === 2 ? `#d8b878` : `#9c917c`));
    box(`#d8b878`, 940, 100, 82, 4);
    words(`Payment`, 56, 190, `600 40px`, `#1c1917`);
    box(`#ffffff`, 56, 230, 700, 470, 18);
    [`Card number`, `Expiry`, `Name on card`].forEach((label, at) => {
        words(label, 96, 290 + at * 120, `400 18px`, `#78716c`);
        box(`#f5f5f4`, 96, 306 + at * 120, 620, 56, 10);
    });
    words(`4242 4242 4242 4242`, 118, 342, `400 20px`, `#1c1917`);
    box(`#ffffff`, 804, 230, 420, 300, 18);
    words(`Your order`, 840, 284, `600 24px`, `#1c1917`);
    [[`Blue jug`, `€38.00`], [`Linen apron × 2`, `€48.00`], [`Shipping`, `€4.90`]].forEach(([item, price], at) => {
        words(item ?? ``, 840, 336 + at * 42, `400 19px`, `#57534e`);
        words(price ?? ``, 1112, 336 + at * 42, `400 19px`, `#1c1917`);
    });
    box(`#b9995f`, 840, 456, 348, 50, 12);
    words(`Pay €90.90`, 958, 488, `600 20px`, `#ffffff`);
    return new Uint8Array(await (await canvas.convertToBlob({ type: `image/png` })).arrayBuffer());
};
let painted: Promise<Uint8Array<ArrayBuffer>> | undefined;

const RECORDING = `checkout-walkthrough.webm`;
const RECORDING_SIZE = 184_320;

/** A file's type and bytes, by its name; undefined for a name no message here carries. */
export const messageFile = async (name: string): Promise<{ readonly type: string; readonly bytes: Uint8Array<ArrayBuffer> } | undefined> => {
    if (name === HEADER_SHOT) {
        return { type: `image/png`, bytes: await (painted ??= paintHeader()) };
    }
    if (name === RECORDING) {
        return { type: `video/webm`, bytes: (await mediaBytes(`web/public/media/${RECORDING}`)) ?? new Uint8Array() };
    }
    const file = FILES.get(name);
    return file === undefined ? undefined : { type: file.type, bytes: encoded(file.body) };
};

/** What a message lists a file's size as; the two drawn on demand are listed at about the size they come to. */
export const sizeOf = (name: string): number =>
    name === HEADER_SHOT ? HEADER_SHOT_SIZE : name === RECORDING ? RECORDING_SIZE : encoded(FILES.get(name)?.body ?? ``).length;

// The box each picture and recording is listed with, and a few pixels of it, as the daemon works them out when a message is
// filed (its s2s/messages/message-looks.ts). A drawing has none there either.
const FRAMES = new Map<string, S2sFileFrame>([
    [`cohorts.png`, { width: 480, height: 300 }],
    [
        HEADER_SHOT,
        {
            width: 1280 * HEADER_SHOT_SCALE,
            height: 800 * HEADER_SHOT_SCALE,
            blur: `UklGRlAAAABXRUJQVlA4IEQAAAAwAwCdASoYAA8APu1orU6ppiSiMAgBMB2JZwAAW51KRgmAAPR30M+LuUJuyntFi3no1qBsBJUEwrFcK5QicCjn4uQAAA==`,
        },
    ],
    [
        RECORDING,
        {
            width: 640,
            height: 360,
            seconds: 8,
            blur: `UklGRpAAAABXRUJQVlA4WAoAAAAQAAAAFwAADQAAQUxQSB4AAAABFyAQSPzxMtlgjYiIA8Jso0lO8jj3PICI/qfhZgFWUDggTAAAALADAJ0BKhgADgA+7WKpTamlo6IwCAEwHYlnAMTYIiPlaC8f32EAAP7rJ5Hay4+uqIXinsPhMfrH6yndShMpim0GK1LtHQ9QWRuAAAA=`,
        },
    ],
]);
export const frameOf = (name: string): S2sFileFrame | undefined => FRAMES.get(name);

// The most a conversation draws a picture into, in the daemon's own box.
const DRAWN = { width: 1536, height: 768 } as const;

/** A picture at the size a conversation draws it, or a frame of the recording; undefined for what is drawn from its file. */
export const smallerPicture = async (name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Blob | undefined> => {
    if (name === RECORDING) {
        return walkthroughFrame(3);
    }
    // what this browser cannot draw has no smaller picture, as on the daemon
    const picture = await createImageBitmap(new Blob([bytes])).catch(() => undefined);
    if (picture === undefined) {
        return undefined;
    }
    const scale = Math.min(1, DRAWN.width / picture.width, DRAWN.height / picture.height);
    const canvas = new OffscreenCanvas(Math.round(picture.width * scale), Math.round(picture.height * scale));
    canvas.getContext(`2d`)?.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return canvas.convertToBlob({ type: `image/webp`, quality: 0.82 });
};
