// The daemon uses a large libuv pool for filesystem/DNS work. Development tools inherit smaller thread pools
// (UV_THREADPOOL_SIZE=4 and GOMAXPROCS=4 so Go-based tools like native `tsgo` don't spawn 100 threads per run on a
// 24-thread host); callers can still choose their own size explicitly in the child's environment or command. A supplied
// environment replaces inheritance, just as it does for spawn: restricted environments must not regain daemon variables.
export const childEnv = (env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    ...(env ?? process.env),
    UV_THREADPOOL_SIZE: env?.["UV_THREADPOOL_SIZE"] ?? "4",
    GOMAXPROCS: env?.["GOMAXPROCS"] ?? "4",
});
