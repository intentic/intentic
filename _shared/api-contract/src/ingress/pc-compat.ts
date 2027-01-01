import { z } from "zod";

// What a PC may be called in a report. The names come out of its firmware, so anyone who posts here can make one up, and the
// public page shows them: a maker is one of these, as the system writes it (base/computer.blood) and in small letters, and a
// model has the shape of one. A serial number can have that shape too. The PC itself keeps those back (base/check.blood), and
// its owner reads the whole report before it goes.
export const PC_MAKERS = (
    `acemagic|acer|alienware|anbernic|aoostar|apple inc.|asrock|asus|asustek computer inc.|aya neo|ayadevice|ayaneo|ayn|azw|beelink|biostar|` +
    `biostar group|bosgame|chuwi|clevo|compaq|dell|dell computer corporation|dell inc.|` +
    `dynabook inc.|emachines|entroware|evga|framework|fujitsu|fujitsu client computing limited|fujitsu siemens|gateway|geekom|gigabyte|` +
    `gigabyte technology co. ltd.|gmktec|google|gpd|hasee computer|hewlett-packard|honor|hp|huananzhi|huawei|ibm|infinix|intel|intel corporation|` +
    `intel r client systems|lenovo|lg electronics|machenike|mechrevo|medion|micro computer hk tech limited|micro electronics inc|micro-star|` +
    `micro-star international co. ltd|micro-star international co. ltd.|microsoft corporation|minisforum|msi|nec|notebook|nzxt|` +
    `one-netbook technology co. ltd.|orangepi|packard bell|panasonic connect co. ltd.|panasonic corporation|positivo tecnologia s.a.|protectli|purism|` +
    `razer|samsung electronics co. ltd.|schenker|sharp|slimbook|sony corporation|star labs|supermicro|system76|teclast|thunderobot|timi|` +
    `topton|toshiba|trigkey|tuxedo|vaio corporation|valve|wortmann ag|xiaomi|xiaomi inc|xmg|zotac`
).split("|");
// The few models without a digit. Nearly every other one has one, and a name, a sentence or a network seldom does.
export const PC_PLAIN_MODELS = (
    `air|aya neo founder|darter pro|flip|flip ds|galago pro|galileo|gazelle|geek|jupiter|kudu|laptop|lemur pro|loki max|loki zero|` +
    `micropc|omen transcend gaming laptop|oryx pro|pangolin|slide|surface book|surface go|surface laptop|surface pro`
).split("|");

// A point only inside a number, which leaves no address and no file.
const PC_WORD = /^(?:[A-Za-z0-9-]{1,20}|[0-9]{1,3}\.[0-9]{1,3})$/u;
const SIX_PAIRS = /^(?:[0-9a-f]{2}[ -]){5}[0-9a-f]{2}$/iu;

const recognised = (maker: string, model: string) =>
    PC_MAKERS.includes(maker.toLowerCase()) &&
    (PC_PLAIN_MODELS.includes(model.toLowerCase()) ||
        (/[0-9]/u.test(model) && /[A-Za-z]/u.test(model) && model.split(" ").every((word) => PC_WORD.test(word)) && !SIX_PAIRS.test(model)));

export const PC_QUESTIONS = ["sound", "microphone", "camera", "bluetooth", "controller", "secondScreen", "wake"] as const;
export const PcQuestionSchema = z.enum(PC_QUESTIONS);
export type PcQuestion = z.infer<typeof PcQuestionSchema>;

const DeviceSchema = z
    .strictObject({
        bus: z.enum(["pci", "usb", "hda", "acpi"]),
        id: z.string().max(9),
        // The kernel we ship names its drivers, never a person or a device.
        driver: z.string().regex(/^(?:[a-z0-9_][a-z0-9_-]{0,63})?$/u),
    })
    .refine(({ bus, id }) =>
        // A vendor's three or four letters and its number for the part, or the two numbers of the other buses.
        bus === "acpi" ? /^[A-Z][A-Z0-9]{2,3}[0-9A-F]{4}$/u.test(id) : /^[a-f0-9]{4}:[a-f0-9]{4}$/u.test(id),
    );

// This is the entire request, including in the preview. The Windows signature document
// names a host and a sandbox, so it cannot accompany this report.
export const PcReportSchema = z
    .strictObject({
        maker: z.string().min(1).max(40),
        model: z.string().min(1).max(40),
        version: z.string().regex(/^20[0-9]{2}\.(?:[1-9]|1[0-2])\.(?:[1-9]|[12][0-9]|3[01])\.[0-9]{1,4}$/u),
        devices: z.array(DeviceSchema).max(64),
        answers: z.partialRecord(PcQuestionSchema, z.enum(["yes", "no", "skip"])),
    })
    .refine(({ maker, model }) => recognised(maker, model));
export type PcReport = z.infer<typeof PcReportSchema>;

const Count = z.number().int().nonnegative();
export const PcSummarySchema = z.strictObject({
    generatedAt: z.iso.datetime(),
    models: z.array(
        z
            .strictObject({
                maker: z.string().max(40),
                model: z.string().max(40),
                lastReported: z.iso.datetime(),
                reports: Count,
                results: z.partialRecord(PcQuestionSchema, z.strictObject({ yes: Count, no: Count })),
            })
            .refine(({ maker, model }) => recognised(maker, model)),
    ),
});
export type PcSummary = z.infer<typeof PcSummarySchema>;
