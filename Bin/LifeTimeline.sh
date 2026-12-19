#!/bin/bash
set -e

url='http://127.0.0.1:4001'
profile="${XDG_DATA_HOME:-$HOME/.local/share}/life-timeline/brave"
systemctl --user start life-timeline.service

for attempt in {1..30}; do
    if curl --silent --fail --max-time 1 "$url/ping" >/dev/null; then
        exec brave-browser --user-data-dir="$profile" --class=Timeline --new-window --app="$url/"
    fi
    sleep 1
done

echo 'Life Timeline did not start. Check systemctl --user status life-timeline.service.' >&2
exit 1
