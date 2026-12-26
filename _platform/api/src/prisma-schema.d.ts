// The database schema's path, for dev.ts.
declare module "*.prisma" {
    const path: string;
    export default path;
}
