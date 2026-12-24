#!/usr/bin/env bash
# Source this and call `stamp_version <file> <version>` to build a Blood program that reports a release's number. Blood
# has no define at build time, so the number is written into the program's one constant for as long as the calling script
# runs (`pub const VERSION: str = "0.0.0"`), and the file is put back however the script ends.
stamp_version() {
  _stamped="$1"
  case "$2" in
    *[!0-9A-Za-z.+-]* | '') echo "error: '$2' is not a version" >&2; return 2 ;;
  esac
  grep -q '^pub const VERSION: str = "0\.0\.0"$' "$_stamped" || {
    echo "error: $_stamped holds no unstamped VERSION" >&2
    return 1
  }
  [ "$2" != 0.0.0 ] || return 0
  trap 'sed -i "s/^pub const VERSION: str = .*/pub const VERSION: str = \"0.0.0\"/" "$_stamped"' EXIT
  sed -i "s/^pub const VERSION: str = .*/pub const VERSION: str = \"$2\"/" "$_stamped"
}
