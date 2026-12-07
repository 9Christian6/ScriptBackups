#!/bin/bash
set -euo pipefail

wallpaper_dir="$HOME/Opt/i3-animated-background/scripts"
source_file="$HOME/Bin/gpu_wallpaper.c"
cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/gpu-wallpaper"
display_key=${DISPLAY:?An X11 display is required}
display_key=${display_key//[^a-zA-Z0-9._-]/_}
mkdir -p "$cache_dir"
exec 9>"${XDG_RUNTIME_DIR:-$cache_dir}/gpu-wallpaper-$display_key.lock"
flock -n 9 || exit 0

binary="$cache_dir/gpu-wallpaper"
if [[ ! -x "$binary" || "$source_file" -nt "$binary" ]]; then
    flags=$(pkg-config --cflags --libs x11 xrandr xfixes gl libpng)
    read -r -a compiler_flags <<< "$flags"
    temporary=$(mktemp "$cache_dir/build.XXXXXX")
    trap 'rm -f -- "$temporary"' EXIT
    cc -std=c17 -O2 -Wall -Wextra "$source_file" -o "$temporary" "${compiler_flags[@]}" -lm
    mv -f -- "$temporary" "$binary"
    trap - EXIT
fi

shopt -s nullglob
frames=("$wallpaper_dir"/RoomAtNightCroppedWithBackground/*.png)
if (( ${#frames[@]} == 0 )); then
    printf 'No GPU wallpaper frames found in %s\n' "$wallpaper_dir" >&2
    exit 1
fi

# The previous feh loop delivered roughly 10 updates per second on this machine.
exec "$binary" "${WALLPAPER_FRAME_INTERVAL_MS:-100}" "${frames[@]}"
