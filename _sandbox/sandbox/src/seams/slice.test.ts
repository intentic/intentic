import { distinctMembers } from "./slice.js";

// The later spread would win silently, and one of the two would never be stopped.
test("a member two slices build, or one the core already holds, throws naming both", () => {
    expect(() => distinctMembers([["aSlice", ["a"]], ["bSlice", ["b"]]], ["config"])).not.toThrow();
    expect(() => distinctMembers([["aSlice", ["a", "shared"]], ["bSlice", ["shared"]]], [])).toThrow("shared is built by both aSlice and bSlice");
    expect(() => distinctMembers([["aSlice", ["logger"]]], ["config", "logger"])).toThrow("logger is built by both the composition core and aSlice");
});
