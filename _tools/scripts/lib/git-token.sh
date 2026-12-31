#!/usr/bin/env bash
# Source this, then `git_token <token>`: git signs in to github.com with it for the rest of the script. For a checkout
# that keeps no credential. In the environment rather than in .git/config or on a command line, where others can read it.
git_token() {
  [ -n "${1:-}" ] || return 0
  GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$1" | base64 | tr -d '\n')"
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" GIT_CONFIG_VALUE_0
}
