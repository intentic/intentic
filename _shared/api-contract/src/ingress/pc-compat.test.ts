import { readFileSync } from "node:fs";
import { PC_MAKERS, PC_PLAIN_MODELS, PC_QUESTIONS, type PcReport, PcReportSchema } from "./pc-compat.js";

const report: PcReport = {
    maker: "ASUSTeK COMPUTER INC.",
    model: "ROG Strix G731GV",
    version: "2026.12.31.1319",
    devices: [{ bus: "pci", id: "10de:1f11", driver: "nvidia" }],
    answers: { sound: "yes", wake: "skip" },
};

describe("the PC report boundary", () => {
    it("takes what real PCs call themselves, and only their maker's name beside it", () => {
        expect(PcReportSchema.parse(report)).toEqual(report);
        // As base/computer.blood writes each: the firmware's own words without brackets, commas and repeats.
        for (const [maker, model] of [
            ["ASUSTeK COMPUTER INC.", "ROG Zephyrus G14 GA401IV"],
            ["ASUSTeK COMPUTER INC.", "ASUS TUF Gaming A15 FA506IV"],
            ["ASUSTeK COMPUTER INC.", "PRIME B550-PLUS"],
            ["LENOVO", "ThinkPad T14s Gen 4"],
            ["LENOVO", "ThinkPad X1 Carbon 7th"],
            ["LENOVO", "Legion 5 15ACH6H"],
            ["HP", "HP ProBook 450 15.6 inch G10 Notebook PC"],
            ["HP", "HP Laptop 15-dw0xxx"],
            ["HP", "HP Z440 Workstation"],
            ["Dell Inc.", "XPS 15 9520"],
            ["Dell Inc.", "Inspiron 15 3511"],
            ["Framework", "Laptop"],
            ["Framework", "Laptop 13 AMD Ryzen 7040Series"],
            ["Apple Inc.", "MacBookPro14 1"],
            ["Micro-Star International Co. Ltd.", "MS-7C91"],
            ["Gigabyte Technology Co. Ltd.", "B550 AORUS ELITE V2"],
            ["Valve", "Jupiter"],
        ]) {
            expect([model, PcReportSchema.safeParse({ ...report, maker, model }).success]).toEqual([model, true]);
        }
        expect(PcReportSchema.safeParse({ ...report, maker: "ROG Strix G731GV" }).success).toBe(false);
        expect(PcReportSchema.safeParse({ ...report, devices: Array.from({ length: 65 }, () => report.devices[0]) }).success).toBe(false);
    });

    it("takes every driver and part the kernel can name", () => {
        const devices = [
            { bus: "acpi", id: "PNP0C0A", driver: "" },
            { bus: "acpi", id: "MSHW0101", driver: "surface_hotplug" },
            { bus: "pci", id: "8086:7e28", driver: "sof-audio-pci-intel-mtl" },
            { bus: "hda", id: "10ec:0287", driver: "snd_hda_codec_alc269" },
        ];
        expect(PcReportSchema.safeParse({ ...report, devices }).success).toBe(true);
    });

    it("rejects extra keys at every level and identifying text in allowed fields", () => {
        for (const value of [
            "office-pc",
            "mywifi",
            "Sarah WiFi",
            "192.168.0.1",
            "aa:bb:cc:dd:ee:ff",
            "person@host.io",
            "my.txt",
            "a0 b1 c2 d3 e4 f5",
            "all good",
            "4c4c4544-0042-3510-8052-b4c04f4a4e32",
        ]) {
            for (const patch of [
                { serial: value },
                { maker: value },
                { model: value },
                { version: value },
                { answers: { sound: value } },
                { answers: { ssid: value } },
                ...["name", "serial", "id", "bus"].map((key) => ({ devices: [{ ...report.devices[0], [key]: value }] })),
            ]) {
                expect(PcReportSchema.safeParse({ ...report, ...patch }).success).toBe(false);
            }
        }
        expect(PcReportSchema.safeParse({ ...report, answers: { extra: "yes" } }).success).toBe(false);
        for (const driver of ["K1N0CV00P", "Sarah WiFi", "192.168.0.1", "aa:bb:cc:dd:ee:ff", "person@host.io", "my.txt"]) {
            expect(PcReportSchema.safeParse({ ...report, devices: [{ ...report.devices[0], driver }] }).success).toBe(false);
        }
        expect(PcReportSchema.safeParse({ ...report, devices: [{ bus: "acpi", id: "OFFICEPC", driver: "" }] }).success).toBe(false);
    });

    it("keeps the vocabulary in ic identical to the shared contract", () => {
        const blood = readFileSync(new URL("../../../../_hosts/ic/src/os/check_report.blood", import.meta.url), "utf8");
        for (const [name, values] of Object.entries({
            MAKERS: PC_MAKERS,
            PLAIN: PC_PLAIN_MODELS,
            QUESTIONS: PC_QUESTIONS,
        })) {
            const line = blood.split("\n").find((text) => text.startsWith(`const ${name}:`));
            expect(JSON.parse(line?.split(" = ")[1] ?? "null")).toEqual(values);
        }
    });
});
