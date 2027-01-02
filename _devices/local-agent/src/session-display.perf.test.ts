import { sessionDisplayIn } from "./session-display.js";

test("sessionDisplayIn scans a 150-variable environment without splitting lines or slicing non-display entries", () => {
    const lines = Array.from({ length: 150 }, (_, i) => {
        switch (i) {
            case 20:
                return "DISPLAY=:0";
            case 50:
                return "WAYLAND_DISPLAY=wayland-0";
            case 80:
                return "XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.ABC";
            case 110:
                return "XDG_SESSION_TYPE=wayland";
            case 140:
                return "XDG_CURRENT_DESKTOP=ubuntu:GNOME";
            case 141:
                return "XAUTHORITY=$'/tmp/quoted\\nvalue'";
            default:
                return `ENVIRONMENT_VAR_${i}=/usr/local/share/value/${i}`;
        }
    });
    const shown = `${lines.join("\n")}\n`;

    const splitSpy = jest.spyOn(String.prototype, "split");
    const sliceSpy = jest.spyOn(String.prototype, "slice");

    let last: ReturnType<typeof sessionDisplayIn> = {};
    try {
        for (let i = 0; i < 500; i += 1) {
            last = sessionDisplayIn(shown);
        }
        const measured = splitSpy.mock.calls.length + sliceSpy.mock.calls.length;

        splitSpy.mockRestore();
        sliceSpy.mockRestore();

        expect(last).toEqual({
            DISPLAY: ":0",
            WAYLAND_DISPLAY: "wayland-0",
            XAUTHORITY: "/run/user/1000/.mutter-Xwaylandauth.ABC",
            XDG_SESSION_TYPE: "wayland",
            XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
        });

        const result = `${last.DISPLAY}|${last.WAYLAND_DISPLAY}|${last.XDG_SESSION_TYPE}|${last.XDG_CURRENT_DESKTOP}|${last.XAUTHORITY}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-session-display ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(2500);
        }
    } finally {
        splitSpy.mockRestore();
        sliceSpy.mockRestore();
    }
});
