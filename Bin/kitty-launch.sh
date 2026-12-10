#!/bin/sh
kitty="$HOME/.local/bin/kitty"
installed=$("$kitty" --version | awk 'NR == 1 {print $2}')

if latest=$(curl -fsSL --max-time 2 https://sw.kovidgoyal.net/kitty/current-version.txt) &&
   [ -n "$installed" ] && [ -n "$latest" ] &&
   dpkg --compare-versions "$latest" gt "$installed"; then
    notify-send "kitty $latest is available" "Installed version: $installed" &
fi

exec "$kitty" "$@"
