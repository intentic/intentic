# Vulkan for every program in the sandbox, on the CPU where it has no GPU (2026-12-07): Mesa's Vulkan drivers and the
# Khronos loader. An app on the owner's own screen needs none of this: every published image has the drivers for real
# chips, where bin/on-screen alone finds them (screen-vulkan.Dockerfile, 2026-12-28).
# Debian ships every Mesa Vulkan driver in one package, 81 MB installed: RADV (AMD), ANV and hasvk (Intel), NVK
# (nouveau), virtio and gfxstream, and lavapipe, Vulkan on the CPU. vulkan-tools adds vulkaninfo, which says what
# device an app reaches (`on-screen vulkaninfo --summary`). In no published profile, since lavapipe also becomes what
# every browser here draws WebGL with, two to three times slower than its own: an image that wants it asks,
# `environment propose vulkan --pack`.
# With lavapipe in the image, the entrypoint's `gpu-run --software-env` pins every process's Vulkan to it
# (VK_DRIVER_FILES, VK_ICD_FILENAMES), as it pins OpenGL to llvmpipe; gpu-run and on-screen take those pins back for
# the one command they put on the GPU. Trixie names lavapipe's manifest lvp_icd.json, the name gpu-run's glob takes.
# 64-bit only, like every pack: no i386 multiarch, which would add i386 package lists to every later apt run in every
# overlay and double the drivers. A program that needs 32-bit drivers brings them in its own fragment.
# The gate is lavapipe answering through the loader with no GPU and no display, as it must in every sandbox.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends mesa-vulkan-drivers libvulkan1 vulkan-tools \
    && icd="$(ls /usr/share/vulkan/icd.d/lvp_icd*.json | head -n 1)" \
    && VK_DRIVER_FILES="$icd" vulkaninfo --summary | grep -q llvmpipe
