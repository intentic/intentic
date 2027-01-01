import { z } from "zod";

// No general string fields. Firmware can put a serial or someone's name even in product_name.
// Recognise model families and their part-number shapes, fail closed for an unfamiliar PC.
// # is one digit, @ one capital letter. Adding a family doesn't create a public listing.
export const PC_FAMILIES = [
    ["ASUSTeK COMPUTER INC.", "ASUS", "ASUSTeK Computer Inc."],
    ["Dell Inc.", "Dell", "Alienware"],
    ["LENOVO", "Lenovo"],
    ["HP", "Hewlett-Packard"],
    ["Framework"],
    ["Microsoft Corporation"],
    ["Acer"],
    ["Apple Inc."],
    ["Micro-Star International Co. Ltd.", "MSI"],
    ["System76"],
    ["Intel Corporation", "Intel Client Systems"],
] as const;
export const PC_MODELS = [
    "ROG Strix|ROG Zephyrus|ROG Flow|ASUS TUF Gaming|ASUS Zenbook|ZenBook|VivoBook|ASUS Vivobook|ASUS Laptop|ROG;@###@@ @###@ @###@@@ @####@@ @####@@@ @@###@@ @@###@@@ G## G##@ G##@#",
    "Latitude|Inspiron|Vostro|Precision|OptiPlex|XPS|Alienware;#### ### ## R# m##",
    "ThinkPad|ThinkBook|IdeaPad|Legion;@## @##s @### @###s @# @##v @##p @##t # ## ##@@@#",
    "HP EliteBook|HP ProBook|HP ZBook|HP Pavilion|HP Laptop|HP ENVY|HP Spectre|HP EliteDesk|HP ProDesk|OMEN by HP;### ###x ###r ## ##-@@#### ##-@@#xxx ##-@@###xx ##-@@####xx",
    "Laptop|Framework Laptop;##",
    "Surface Laptop|Surface Pro|Surface Book|Surface Go|Surface Laptop Studio;# ## #+",
    "Aspire|Swift|Predator|Nitro;@###-## @###-##@ @@###-## @@###-##@ # ###",
    "MacBookPro|MacBookAir|iMac|Macmini|MacPro;## #",
    "Modern|Katana|Stealth|Raider|Prestige|GF;## @##@@ @@##",
    "Lemur Pro|Oryx Pro|Galago Pro|Pangolin|Thelio;# ##",
    "NUC;##@@@# ##@@@#@ #@@@#",
] as const;

// Literal families and small, fixed masks. Mirror the vocabulary in ic with pc-compat.test.ts.
export const PC_DRIVERS = `ahci amdgpu amdxhci apple-gmux ath10k_pci ath11k_pci ath12k_pci ath9k atl1c atl1e atlantic ax88179_178a
battery bnx2 brcmfmac brcmsmac btusb button cdc_acm cdc_ether cdc_mbim cdc_ncm cdc_wdm cdc_eem cdrom coretemp
dell_laptop dw_dmac_pci dwc3 e1000 e1000e ehci-pci ehci_hcd elants_i2c evdi fan firewire_ohci forcedeth ftdi_sio
hid-generic hid-multitouch hid-sony hid-playstation hid-steam hid-nintendo i2c_designware i2c_hid_acpi i2c_i801 i801_smbus
i915 ideapad_acpi igb igc intel-hid intel-lpss intel-lpss-pci intel_pch_thermal intel_rapl_msr intel_vsec iosf_mbi
ipheth iwlwifi ixgbe kvm_intel lpc_ich mei_me mt7921e mt7925e nouveau nvme nvidia nvidia-gpu nvidia_drm ohci-pci
pcieport pinctrl_alderlake pinctrl_tigerlake processor psmouse qmi_wwan r8152 r8169 radeon rndis_host rtc_cmos
rtl8192ce rtl8xxxu rtsx_pci rtsx_usb rtw88_8822ce rtw89_8852ae rtw89_8852be rtw89_8852ce serial serial8250
sdhci-pci snd_hda_intel snd_hda_codec_generic snd_hda_codec_hdmi snd_hda_codec_realtek snd_hda_codec_cirrus
snd_sof_pci_intel_tgl snd_sof_pci_intel_cnl snd-usb-audio snd_usb_audio sof-audio-pci-intel-tgl sof-audio-pci-intel-cnl
thunderbolt thermal tpm_crb tpm_tis uas ucsi_acpi uhci_hcd usb-storage usbhid uvcvideo vfio-pci video virtio-pci vmd
vmwgfx wacom xpad xhci_hcd xhci-pci xe`.split(/\s+/u);
export const PC_ACPI =
    "ACPI AMD AMDI ASUS ATK BCM DELL DLL ELAN ETD FTE GPI HPQ I2C INTC INT LEN LNX MSFT NVDA PNP QCOM QEMU SYNA SYN WAC WCOM".split(" ");
export const PC_QUESTIONS = ["sound", "microphone", "camera", "bluetooth", "controller", "secondScreen", "wake"] as const;
export const PcQuestionSchema = z.enum(PC_QUESTIONS);
export type PcQuestion = z.infer<typeof PcQuestionSchema>;

const matches = (word: string, mask: string) =>
    word.length === mask.length &&
    [...mask].every((c, i) => (c === "#" ? /[0-9]/u.test(word.charAt(i)) : c === "@" ? /[A-Z]/u.test(word.charAt(i)) : word[i] === c));

// Only the matching family can use its generation or size suffix. A stray number
// after a model can be an asset tag. Dell's two-part XPS names are the exception.
export const PC_SUFFIXES = [
    "",
    "####",
    "Gen #|Gen ##|Gen #i|Gen #a|Carbon Gen #|Carbon Gen ##",
    "G#|G##|## inch G# Notebook PC|## inch G## Notebook PC",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
] as const;

const recognised = (maker: string, model: string) => {
    const family = PC_FAMILIES.findIndex((makers) => makers.some((name) => name === maker));
    const rule = PC_MODELS[family];
    if (!rule || model.length > 40) {
        return false;
    }
    const [names = "", masks = ""] = rule.split(";");
    return names.split("|").some((name) => {
        if (!model.startsWith(`${name} `)) {
            return false;
        }
        const tail = model.slice(name.length + 1);
        const [part = "", ...rest] = tail.split(" ");
        if (!masks.split(" ").some((mask) => matches(part, mask))) {
            return false;
        }
        if (!rest.length) {
            return true;
        }
        if (family === 1 && (name !== "XPS" || part.length !== 2)) {
            return false;
        }
        return PC_SUFFIXES[family]?.split("|").some((mask) => mask !== "" && matches(rest.join(" "), mask));
    });
};

const DeviceSchema = z
    .strictObject({
        bus: z.enum(["pci", "usb", "hda", "acpi"]),
        id: z.string().max(9),
        driver: z.union([z.literal(""), z.enum(PC_DRIVERS)]),
    })
    .refine(({ bus, id }) =>
        bus === "acpi" ? PC_ACPI.includes(id.slice(0, -4)) && /^[A-Z0-9]{3,4}[0-9A-F]{4}$/u.test(id) : /^[a-f0-9]{4}:[a-f0-9]{4}$/u.test(id),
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
