#!/usr/bin/env bash
# Signs a release of Intentic OS and puts it where every machine looks: publish-os.sh <image folder>
#
# <image folder> is what _hosts/os/image/assemble.sh, sources.sh and sign.sh left: release.json, kernel.efi, stick.efi,
# shimx64.efi, root.img, nvidia-580.img, disk.img, SOURCES.txt and the kernel's source. release.json says which version it is and on which
# channel. The keys are in OS_RELEASE_SIGNING_KEY and OS_RELEASE_PQ_SIGNING_SEED (release-os-sign.mjs), and `gh` is signed in.
#
# The arm64 server has a separate pair of tags prefixed os-arm64-, shimaa64.efi and no NVIDIA part.
# Two GitHub releases, which https://intentic.dev/os/system leads to (_site/site/src/lib/worker/os-releases.ts):
#   os-<version>   the files of this release, which never change
#   os-<channel>   release.json and its two signatures, written over each time. release.json goes last, so it never names a
#                  version that is not there. A machine that asks between the files is told of a signature that does not
#                  fit and asks again later.
# Neither is ever GitHub's "latest": the app's own downloads go by that. Running it again after it broke off is safe.
set -euo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
. "$repo/_tools/scripts/lib/git-token.sh"
cd "$1"
folder=$PWD
{ read -r version; read -r channel; read -r edition; read -r arch; } < <(jq -r '.release | .version, .channel, .edition, .arch' release.json)
[[ $version =~ ^[0-9]{4}\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "error: $version is not a version" >&2; exit 1; }
[[ $channel == beta || $channel == stable ]] || { echo "error: $channel is no channel" >&2; exit 1; }
# An image for tests (OS_HARNESS) has a root shell in it. The names of its files stand in the file system as they are.
if grep -aqF on-a-pc.sh root.img; then echo "error: this image is one for tests, with a root shell in it" >&2; exit 1; fi
# A kernel that can be traced (OS_TRACE) is for PCs of our own.
if grep -aqF tracing-kernel root.img; then echo "error: this image has a kernel that can be traced" >&2; exit 1; fi
# A PC with Secure Boot on starts no other. Its owner confirms the certificate in keys/ once, and no second one.
for kernel in kernel.efi stick.efi; do
  sbverify --cert <(openssl x509 -in "$repo/_hosts/os/keys/boot.x509.bin") $kernel > /dev/null 2>&1 ||
    { echo "error: $kernel is not signed for Secure Boot with our key (_hosts/os/image/sign.sh)" >&2; exit 1; }
done
case $arch in
  amd64)
    tag=os shim=shimx64.efi extra=(nvidia-580.img)
    [ "$edition" = desktop ] || { echo "error: the feed has one edition, the desktop's, and this is the $edition one" >&2; exit 1; }
    # The system says which driver an older NVIDIA card has. Without the file such a PC would ask for it for ever.
    older=$(jq -r '.olderCard.bytes // empty' release.json)
    [ -n "$older" ] && [ "$(stat -c %s nvidia-580.img 2> /dev/null)" = "$older" ] || { echo "error: nvidia-580.img is not the one release.json names" >&2; exit 1; }
    ;;
  arm64)
    tag=os-arm64 shim=shimaa64.efi extra=()
    [ "$edition" = server ] && [ ! -e nvidia-580.img ] && jq -e 'has("olderCard") | not' release.json >/dev/null ||
      { echo "error: arm64 takes only a server image without nvidia-580.img" >&2; exit 1; }
    ;;
  *) echo "error: unknown image processor: $arch" >&2; exit 1 ;;
esac

newest=$(gh release download "$tag-$channel" --pattern release.json --output - 2> /dev/null | jq -r .release.version || true)
if [ -n "$newest" ] && [ "$newest" != "$version" ] && [ "$(printf '%s\n' "$newest" "$version" | sort -V | tail -1)" != "$version" ]; then
  echo "error: $channel already has $newest, and no machine goes back to $version" >&2
  exit 1
fi

draft=$(gh release view "$tag-$version" --json isDraft --jq .isDraft 2> /dev/null || true)
if [ "$draft" != false ]; then
  (cd "$repo" && pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-os-sign.mjs "$folder")
  stick=Intentic-OS-$version.img
  if [ "$arch" = arm64 ]; then stick=Intentic-OS-arm64-$version.img; fi
  ln -f disk.img "$stick"
  files=("$stick" root.img kernel.efi "${extra[@]}" "$shim" release.json release.sig release.slh.sig SOURCES.txt linux-*.tar.xz)
  for file in "${files[@]}"; do
    # What GitHub takes for one file.
    [ "$(stat -c %s "$file")" -lt $((2 << 30)) ] || { echo "error: $file has 2 GiB or more, which a GitHub release does not take" >&2; exit 1; }
  done
  sha256sum "${files[@]}" > SHA256SUMS
  note="Intentic OS as a USB stick's image, **$stick**, and the files installed machines update themselves with."
  # A draft until all of it is up. One that is there already broke off.
  [ "$draft" != true ] || gh release delete "$tag-$version" --yes
  # The tag first, and with git: GitHub refuses one that `gh` makes when a workflow changed on main since this commit
  # (release-keep.sh). One that is there already, from a run that broke off, stays.
  if [ -n "${GITHUB_SHA:-}" ]; then
    (git_token "${GH_TOKEN:-}" && git -C "$repo" push --quiet origin "$GITHUB_SHA:refs/tags/$tag-$version")
  fi
  gh release create "$tag-$version" --draft --prerelease --latest=false --title "Intentic OS $version" \
    --notes "$note

Installing erases the PC's disk: [how it goes](https://intentic.dev/docs/intentic-os/). SOURCES.txt says what is in it and where the source of each part is." \
    "${files[@]}" SHA256SUMS
  gh release edit "$tag-$version" --draft=false --prerelease --latest=false
else
  echo "$tag-$version is published: its own signatures go to the channel"
  gh release download "$tag-$version" --clobber --pattern 'release.*'
fi

gh release view "$tag-$channel" > /dev/null 2>&1 || gh release create "$tag-$channel" --prerelease --latest=false --title "Intentic OS: the $channel channel" \
  --notes "Which release machines on this channel update to. There is nothing here to download by hand."
gh release upload "$tag-$channel" release.sig release.slh.sig --clobber
gh release upload "$tag-$channel" release.json --clobber
echo "Intentic OS $version is on $channel"
