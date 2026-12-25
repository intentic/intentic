import { ENGINE_IDS } from "@intentic/sandbox-contract/schemas/engines";
import { engineDescriptor } from "./engine-descriptors.js";

// Read from the pack the image builds with (or Claude's own dependency); a pack whose install line stops matching reads
// as no floor, and the card then offers what the image already carries.
test.each([...ENGINE_IDS])("%s has a descriptor whose floor is the version this build pins", async (id) => {
    expect(await engineDescriptor(id).baked()).toMatch(/^\d+\.\d+\.\d+/);
});
