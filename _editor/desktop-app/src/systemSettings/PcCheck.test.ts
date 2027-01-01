import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();
const { createApp } = await import("vue");
const { formatDateTime } = await import("@intentic/ui");
const { installI18n } = await import("@intentic/ui/i18n");
const { registerDesktopCatalog } = await import("../i18n");
const { IconStub } = await import("@intentic/ui/testing");
const { default: PcCheck } = await import("./PcCheck.vue");

const who = { maker: "ASUS", model: "ROG Strix G731GV", version: "2026.12.31.946" };
const device = { bus: "pci", id: "8086:abcd", driver: "i915" };
const local = {
    devices: [device],
    graphics: [device],
    sound: "both",
    network: [],
    tpm: true,
    secureBoot: "on",
    sleepCan: true,
    lastSleep: 1798805764,
    lastWake: 1798805878,
    sleepFailed: 0,
    crashes: 1,
};
const sent: unknown[] = [];
const probes: string[] = [];
const preview = (answers: unknown) => JSON.stringify({ ...who, devices: [device], answers }, null, 2);
let extra = false;

beforeAll(registerDesktopCatalog);
beforeEach(() => {
    sent.length = probes.length = 0;
    extra = false;
    mockIPC((command, data) => {
        if (command === "os_pc_share") {
            sent.push(data);
            return;
        }
        if (command !== "os_pc_check") {
            return;
        }
        const { check } = data as { check: { probe?: string; answers?: unknown } };
        if (check.probe) {
            probes.push(check.probe);
            return { detail: check.probe === "camera" ? null : "" };
        }
        return { ...who, questions: ["sound", "camera"], told: local, share: extra ? '{"serial":"abc"}' : preview(check.answers ?? {}) };
    });
});

const appForTest = () => {
    const app = createApp(PcCheck);
    app.component("Icon", IconStub);
    app.directive("tooltip", {});
    installI18n(app);
    return app;
};
let app: ReturnType<typeof appForTest>;
afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
    clearMocks();
});

const mount = () => {
    const target = document.createElement("div");
    document.body.append(target);
    app = appForTest();
    app.mount(target);
    return target;
};

const click = async (label: string) => {
    const button = () => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label && !item.disabled);
    await waitFor(() => expect(button()?.textContent?.trim()).toBe(label));
    button()?.click();
};

it("probes only on demand, asks only after success, and shares the entire preview just on Share", async () => {
    const target = mount();
    await click("Check this PC");
    await waitFor(() => expect(target.textContent).toContain("i915"));
    expect(target.textContent).toContain(formatDateTime(local.lastSleep * 1000));
    expect(target.textContent).toContain(formatDateTime(local.lastWake * 1000));
    expect(probes).toEqual([]);
    expect(target.textContent).not.toContain("Do you hear this?");
    await click("Start test");
    await click("Yes");
    await click("Start test");
    await waitFor(() => expect(target.textContent).toContain("Test unavailable"));
    expect(target.textContent).not.toContain("Does the camera show a picture?");
    expect(probes).toEqual(["sound", "camera"]);
    await click("Skip");
    await waitFor(() => expect(target.textContent).toContain("Nothing leaves this PC unless you share a report."));
    await click("Review report");
    await waitFor(() => expect(target.textContent).toContain("8086:abcd"));
    expect(target.textContent).toContain("Intentic publishes totals by model on intentic.dev.");
    expect(sent).toEqual([]);
    await click("Share report");
    await waitFor(() => expect(target.textContent).toContain("Report sent"));
    const answers = { sound: "yes", camera: "skip" };
    expect(sent).toEqual([{ answers, preview: preview(answers) }]);
    await click("Close");
    await click("Check this PC");
    await click("Skip");
    await click("Skip");
    await click("Review report");
    await click("Cancel");
    expect(sent.length).toBe(1);
});

it("refuses a preview that is outside the contract", async () => {
    const target = mount();
    await click("Check this PC");
    await click("Skip");
    await click("Skip");
    extra = true;
    await click("Review report");
    await waitFor(() => expect(target.textContent).toContain("Could not finish"));
    expect(target.textContent).not.toContain("Share report");
    expect(sent).toEqual([]);
});
