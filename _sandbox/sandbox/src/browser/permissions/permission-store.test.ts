import { memoryPermissionStore } from "./permission-store.js";

// What a profile remembers each site may do: only a standing answer is kept, "ask" is the absence of one, and a site with
// no answers left leaves the file.
test("an answer is kept for its site and permission alone, the latest one standing, until ask forgets it", async () => {
    const [maps, other] = ["https://maps.example", "https://other.example"];
    const store = memoryPermissionStore();
    await store.set(maps, "geolocation", "allow");
    await store.set(maps, "notifications", "allow");
    await store.set(maps, "notifications", "block");
    await store.set(other, "clipboard-read", "allow");
    expect(await store.sites()).toEqual({ [maps]: { geolocation: "allow", notifications: "block" }, [other]: { "clipboard-read": "allow" } });
    expect([await store.settingOf(maps, "geolocation"), await store.settingOf(other, "geolocation")]).toEqual(["allow", "ask"]);
    await store.set(other, "clipboard-read", "ask");
    expect(await store.sites()).toEqual({ [maps]: { geolocation: "allow", notifications: "block" } });
});
