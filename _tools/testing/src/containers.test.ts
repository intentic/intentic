import { startContainer } from "./containers.js";

const gone = () => new Error("(HTTP code 404) no such container - No such container: 156374b630ce ");

test("starts again once when a container vanished under the start", async () => {
    const start = jest.fn<() => Promise<string>>().mockRejectedValueOnce(gone()).mockResolvedValueOnce("up");
    expect(await startContainer(start)).toBe("up");
    expect(start).toHaveBeenCalledTimes(2);
});

test("fails when it vanishes twice", async () => {
    const start = jest.fn<() => Promise<string>>().mockRejectedValue(gone());
    await expect(startContainer(start)).rejects.toThrow("no such container");
    expect(start).toHaveBeenCalledTimes(2);
});

test("passes any other failure on at once", async () => {
    const start = jest.fn<() => Promise<string>>().mockRejectedValue(new Error("port 5432 not bound"));
    await expect(startContainer(start)).rejects.toThrow("port 5432 not bound");
    expect(start).toHaveBeenCalledTimes(1);
});
