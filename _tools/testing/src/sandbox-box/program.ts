// A release's program put beside the one a sandbox runs, and netd asked to switch to it, without `ic`: in the shape
// _hosts/ic/src/sandbox/switching/place.blood leaves and _sandbox/netd/crates/netd/src/switching.blood reads. A copy of the
// image's own daemon with what it shares linked, so it is laid in a second and runs from a folder of its own.

export const PROGRAMS = "/opt/intentic/programs";
export const NEXT_PROGRAM = `${PROGRAMS}/next`;
/** The daemon's module of the program laid by `switchScript`, for a `main` that writes another in its place. */
export const NEXT_MAIN = `${NEXT_PROGRAM}/opt/sandbox/dist/main.js`;

// Every value is a constant above, so no line of it can end the text early.
const written = (path: string, value: object): string => `cat > ${path} <<'JSON'\n${JSON.stringify(value)}\nJSON`;

/** The bash that lays the program `next`, runs `main` to change it, and asks for the switch. */
export const switchScript = (main = ""): string => `set -eu
mkdir -p ${PROGRAMS}/image/opt ${NEXT_PROGRAM}/opt/sandbox
ln -sfn /opt/sandbox ${PROGRAMS}/image/opt/sandbox
ln -sfn image ${PROGRAMS}/current
ln -s /opt/sandbox/* ${NEXT_PROGRAM}/opt/sandbox/
rm ${NEXT_PROGRAM}/opt/sandbox/dist
cp -a /opt/sandbox/dist ${NEXT_PROGRAM}/opt/sandbox/dist
${main}
${written(`${PROGRAMS}/image/program.json`, { format: 1, id: "image", main: "/opt/sandbox/dist/main.js" })}
${written(`${NEXT_PROGRAM}/program.json`, { format: 1, id: "next", main: NEXT_MAIN })}
printf '{"format":1,"at":%s,"id":"next"}' "$(date +%s%3N)" > ${PROGRAMS}/ask.next
mv ${PROGRAMS}/ask.next ${PROGRAMS}/ask.json`;
