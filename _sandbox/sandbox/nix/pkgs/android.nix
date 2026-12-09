# The Android SDK the workspace's android overlay block installed (_editor/android-native, _devices/android), composed
# with nixpkgs' androidenv: platform-tools, platforms 36 and 37.0, build-tools 36.0.0, NDK 29.0.14206865, the emulator,
# and API 31's (the Galaxy S10's) default system image. Licensed by Google, not redistributable: nixpkgs refuses to
# evaluate it until the workspace's config.nix sets `android_sdk.accept_license = true;` (and allowUnfree), and the
# public cache never carries it.
#
# ANDROID_HOME and its siblings point at it from the profile's env.d (share/intentic-environment/env.d), which every
# shell and turn reads (each set only where nothing set it already), so Gradle and Flutter find it without a
# `flutter config`.
{
  lib,
  stdenv,
  androidenv,
  writeTextDir,
  symlinkJoin,
}:
let
  ndkVersion = "29.0.14206865";
  # The emulator runs the host's own architecture.
  abi =
    {
      x86_64-linux = "x86_64";
      aarch64-linux = "arm64-v8a";
    }
    .${stdenv.hostPlatform.system};

  composition = androidenv.composeAndroidPackages {
    platformVersions = [
      "36"
      "37.0"
    ];
    buildToolsVersions = [ "36.0.0" ];
    includeNDK = true;
    ndkVersions = [ ndkVersion ];
    includeEmulator = "if-supported";
    # What the overlay installed, and no more: CMake and the sources stay out.
    includeCmake = false;
  };

  # API 31's image alone: composed apart, because androidenv adds an image for every platform it is given, and 36 and
  # 37.0 would bring a gigabyte each.
  images31 =
    (androidenv.composeAndroidPackages {
      platformVersions = [ "31" ];
      includeSystemImages = "if-supported";
      systemImageTypes = [ "default" ];
      abiVersions = [ abi ];
    }).system-images;

  # androidsdk is callPackage'd with the script that links every part in: the image goes in the same way, as androidenv
  # links its own (compose-android-packages.nix, linkSystemImages).
  sdk = composition.androidsdk.override (old: {
    postInstall = old.postInstall + ''
      ${lib.concatMapStrings (image: ''
        apiVersion=$(basename $(echo ${image}/libexec/android-sdk/system-images/*))
        type=$(basename $(echo ${image}/libexec/android-sdk/system-images/*/*))
        mkdir -p system-images/$apiVersion
        ln -s ${image}/libexec/android-sdk/system-images/$apiVersion/$type system-images/$apiVersion/$type
      '') images31}
    '';
  });
  home = "${sdk}/libexec/android-sdk";
in
symlinkJoin {
  name = "android-sdk-intentic";
  paths = [
    sdk
    (writeTextDir "share/intentic-environment/env.d/android-sdk.env" ''
      ANDROID_HOME=${home}
      ANDROID_SDK_ROOT=${home}
      ANDROID_NDK_HOME=${home}/ndk/${ndkVersion}
      ANDROID_NDK_ROOT=${home}/ndk/${ndkVersion}
    '')
  ];
  passthru = { inherit composition sdk; };
  meta = sdk.meta // {
    description = "The Android SDK the workspace builds with: platforms 36 and 37.0, NDK ${ndkVersion}, the emulator and API 31's image";
  };
}
