import { readFileSync } from "node:fs";
import { PC_ACPI, PC_DRIVERS, PC_FAMILIES, PC_MODELS, PC_QUESTIONS, PC_SUFFIXES, type PcReport, PcReportSchema } from "./pc-compat.js";

const report: PcReport = {
    maker: "ASUSTeK COMPUTER INC.",
    model: "ROG Strix G731GV",
    version: "2026.12.31.1319",
    devices: [{ bus: "pci", id: "10de:1f11", driver: "nvidia" }],
    answers: { sound: "yes", wake: "skip" },
};

describe("the PC report boundary", () => {
    it("accepts only model shapes for the named maker, and hardware IDs for their bus", () => {
        expect(PcReportSchema.parse(report)).toEqual(report);
        expect(PcReportSchema.safeParse({ ...report, maker: "LENOVO", model: "ThinkPad T14s Gen 4" }).success).toBe(true);
        expect(PcReportSchema.safeParse({ ...report, maker: "Dell Inc.", model: "Latitude 5420" }).success).toBe(true);
        expect(PcReportSchema.safeParse({ ...report, maker: "Dell Inc.", model: "XPS 15 9520" }).success).toBe(true);
        expect(PcReportSchema.safeParse({ ...report, maker: "Dell Inc.", model: "Latitude 5420 1234" }).success).toBe(false);
        expect(PcReportSchema.safeParse({ ...report, model: "ROG Strix G731GV 1234" }).success).toBe(false);
        expect(
            PcReportSchema.safeParse({ ...report, maker: "Framework", model: "Laptop 13", devices: [{ bus: "acpi", id: "PNP0C0A", driver: "" }] })
                .success,
        ).toBe(true);
        expect(PcReportSchema.safeParse({ ...report, devices: Array.from({ length: 65 }, () => report.devices[0]) }).success).toBe(false);
    });

    it("rejects extra keys at every level and identifying text in allowed fields", () => {
        for (const value of [
            "K1N0CV00P",
            "office-pc",
            "office-pc2",
            "mywifi",
            "Sarah WiFi",
            "192.168.0.1",
            "aa:bb:cc:dd:ee:ff",
            "person@host.io",
            "my.txt",
            "all good",
            "ROG Strix G731GV SN012345",
        ]) {
            for (const patch of [
                { serial: value },
                { maker: value },
                { model: value },
                { version: value },
                { answers: { sound: value } },
                { answers: { ssid: value } },
                ...["name", "serial", "driver", "id", "bus"].map((key) => ({ devices: [{ ...report.devices[0], [key]: value }] })),
            ]) {
                expect(PcReportSchema.safeParse({ ...report, ...patch }).success).toBe(false);
            }
        }
        expect(PcReportSchema.safeParse({ ...report, answers: { extra: "yes" } }).success).toBe(false);
        expect(PcReportSchema.safeParse({ ...report, devices: [{ bus: "acpi", id: "OFFICEPC", driver: "" }] }).success).toBe(false);
    });

    it("keeps the vocabulary in ic identical to the shared contract", () => {
        const blood = readFileSync(new URL("../../../../_hosts/ic/src/os/check_report.blood", import.meta.url), "utf8");
        for (const [name, values] of Object.entries({
            MAKERS: PC_FAMILIES.map((row) => row.join("|")),
            MODELS: PC_MODELS,
            DRIVERS: PC_DRIVERS,
            ACPI: PC_ACPI,
            SUFFIXES: PC_SUFFIXES,
            QUESTIONS: PC_QUESTIONS,
        })) {
            const line = blood.split("\n").find((text) => text.startsWith(`const ${name}:`));
            expect(JSON.parse(line?.split(" = ")[1] ?? "null")).toEqual(values);
        }
    });
});
