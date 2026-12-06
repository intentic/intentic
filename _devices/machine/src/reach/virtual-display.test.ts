import { VIRTUAL_DISPLAY_HARDWARE_IDS, virtualDisplayInstallScript } from "./virtual-display.js";

test("the detection list matches the hardware ids of known virtual display adapters", () => {
    const detected = (ids: readonly string[]): boolean => ids.some((id) => VIRTUAL_DISPLAY_HARDWARE_IDS.includes(id.toLowerCase()));
    for (const id of [
        "Root\\MttVDD",
        "MttVDD",
        "Root\\SudoMaker\\SudoVDA",
        "Root\\Parsec\\VDA",
        "usbmmIdd",
        "Root\\RustDeskIddDriver",
        "Root\\IddSampleDriver",
        "Root\\VirtualDisplayDriver",
    ]) {
        expect(detected([id])).toBe(true);
    }
    expect(detected(["PCI\\VEN_10DE&DEV_2C59", "ROOT\\BasicDisplay", "ROOT\\MTTVDD-old"])).toBe(false);
    expect(new Set(VIRTUAL_DISPLAY_HARDWARE_IDS).size).toBe(VIRTUAL_DISPLAY_HARDWARE_IDS.length);
});

test("pins the driver-only archive and checks its catalog before modifying Windows", () => {
    const script = virtualDisplayInstallScript()!;
    expect(script.match(/https:\/\/[^']+/gu)).toEqual([
        "https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/26.12.3/VirtualDisplayDriver-x64.Driver.Only.zip",
    ]);
    expect(script).toContain("9238068c6288e05445381e7bfb111d71e1a554d44f5f9293d5156d181c83c066");
    expect(script).toContain("3CF8CF26D8BA266C3A483AB7D26D4A818E317D76");
    expect(script.indexOf("Get-FileHash")).toBeLessThan(script.indexOf("Expand-Archive"));
    expect(script.indexOf("Get-AuthenticodeSignature")).toBeLessThan(script.indexOf("/add-driver"));
    expect(script).toContain("<monitors><count>1</count></monitors>");
    expect(script).toContain("<width>1920</width><height>1080</height><refresh_rate>60</refresh_rate>");
    expect(script).not.toMatch(/Restart-Computer|\/reboot|bcdedit/iu);
});
