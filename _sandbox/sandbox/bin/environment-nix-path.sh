# The sandbox's Nix profile on PATH (bin/environment-nix.mjs), sourced by every shell: login shells (/etc/profile.d),
# zsh of every kind (/etc/zsh/zshenv) and interactive bash (/etc/bash.bashrc). Its bin/, then Nix's own, go after
# Intentic's dirs and before Debian's (/usr/sbin, /usr/bin, /sbin, /bin), so a Nix toolchain wins over the image's
# Debian one but never shadows an Intentic command; src/environment/nix/nix-profile.ts puts them in the same place on a
# turn's PATH. Only while /nix exists, and once. Plain sh, no external command: it runs as each shell starts.
if [ -d /nix ]; then
    case ":${PATH-}:" in
    *:/nix/var/nix/profiles/intentic/bin:*) ;;
    *)
        _intentic_nix_rest="${PATH-}:"
        _intentic_nix_path=
        _intentic_nix_put=
        while [ -n "$_intentic_nix_rest" ]; do
            _intentic_nix_dir="${_intentic_nix_rest%%:*}"
            _intentic_nix_rest="${_intentic_nix_rest#*:}"
            if [ -z "$_intentic_nix_put" ]; then
                case "$_intentic_nix_dir" in
                /usr/sbin | /usr/bin | /sbin | /bin)
                    _intentic_nix_path="${_intentic_nix_path:+$_intentic_nix_path:}/nix/var/nix/profiles/intentic/bin:/nix/var/nix/profiles/intentic-nix/bin"
                    _intentic_nix_put=1
                    ;;
                esac
            fi
            [ -n "$_intentic_nix_dir" ] && _intentic_nix_path="${_intentic_nix_path:+$_intentic_nix_path:}$_intentic_nix_dir"
        done
        [ -n "$_intentic_nix_put" ] || _intentic_nix_path="${_intentic_nix_path:+$_intentic_nix_path:}/nix/var/nix/profiles/intentic/bin:/nix/var/nix/profiles/intentic-nix/bin"
        PATH="$_intentic_nix_path"
        export PATH
        unset _intentic_nix_rest _intentic_nix_path _intentic_nix_put _intentic_nix_dir
        ;;
    esac
fi
