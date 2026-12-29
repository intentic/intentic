import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { misfits } from "./check/patches.js";

const PATCHES = join(import.meta.dirname, "../patches");
// A backport, by the change it is of, or ours, by why it is there and nobody else has it.
const UPSTREAM =
    /^Upstream: https:\/\/(?:crrev\.com\/|chromium-review\.googlesource\.com\/|[\w-]+\.googlesource\.com\/\S+\/\+\/|github\.com\/chromiumembedded\/cef\/(?:commit|pull)\/)\S+$/mu;
const OURS = /^Ours: \S.{40,}/mu;

// The day upstream has a change, or drops what one works around, is the day to delete the patch, and only its header can say
// where to look.
test.each(readdirSync(PATCHES))("%s says where it comes from", (name) => {
    const [header = ""] = readFileSync(join(PATCHES, name), "utf8").split(/^---$/mu);
    expect([UPSTREAM.test(header), OURS.test(header)].filter(Boolean)).toHaveLength(1);
});

// What CEF's two scripts say, cut from runs on patches broken for it.
const UPDATER = `--> Reading patch file /tmp/w/src/cef/patch/patches/gritsettings.patch
--> Skipping non-existing file /tmp/w/src/tools/gritsettings/resource_ids.spec
--> Applying patch to /tmp/w/src
can't find file to patch at input line 5
Perhaps you used the wrong -p or --strip option?
The text leading up to this was:
--------------------------
|diff --git tools/gritsettings/resource_ids.spec tools/gritsettings/resource_ids.spec
|--- tools/gritsettings/resource_ids.spec
|+++ tools/gritsettings/resource_ids.spec
--------------------------
No file to patch.  Skipping patch.
1 out of 1 hunk ignored
--> Reading patch file /tmp/w/src/cef/patch/patches/intentic_ffmpeg_codecs.patch
patching file libavcodec/libopenh264dec.c
Hunk #8 succeeded at 348 with fuzz 1.
--> Reading patch file /tmp/w/src/cef/patch/patches/intentic_media_codecs.patch
patching file media/base/supported_types.cc
Hunk #2 FAILED at 453.
1 out of 3 hunks FAILED -- saving rejects to file media/base/supported_types.cc.rej
!!!! FAILED PATCHES, fix manually and run with --resave
gritsettings:
  Patch command exited with code 1
intentic_media_codecs:
  Hunk #2 FAILED at 453.
  1 out of 3 hunks FAILED -- saving rejects to file media/base/supported_types.cc.rej`;
const PATCHER = `
Apply gritsettings.patch in /tmp/w/src
\t7\t0\ttools/gritsettings/resource_ids.spec
... failed to apply:
\terror: tools/gritsettings/resource_ids.spec: No such file or directory

Apply gn_config.patch in /tmp/w/src
\t2\t0\t.gn
... successfully applied.

Apply intentic_media_codecs.patch in /tmp/w/src
\t11\t2\tmedia/base/supported_types.cc
... failed to apply:
\terror: patch failed: media/base/supported_types.cc:447
\terror: media/base/supported_types.cc: patch does not apply`;

test.each([
    ["patch_updater.py", UPDATER],
    ["patcher.py", PATCHER],
])("names each patch that does not fit, and its file, from what %s says", (_, said) => {
    expect(misfits(said).map(({ patch, file }) => [patch, file])).toEqual([
        ["gritsettings", "tools/gritsettings/resource_ids.spec"],
        ["intentic_media_codecs", "media/base/supported_types.cc"],
    ]);
});
