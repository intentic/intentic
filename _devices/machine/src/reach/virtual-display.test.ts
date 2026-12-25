import { virtualDisplayInstallScript } from "./virtual-display.js";

test("the driver's archive and catalog are checked before Windows is modified, and nothing restarts it", () => {
    const script = virtualDisplayInstallScript()!;
    expect(script.indexOf("Get-FileHash")).toBeLessThan(script.indexOf("Expand-Archive"));
    expect(script.indexOf("Get-AuthenticodeSignature")).toBeLessThan(script.indexOf("/add-driver"));
    expect(script).not.toMatch(/Restart-Computer|\/reboot|bcdedit/iu);
});
