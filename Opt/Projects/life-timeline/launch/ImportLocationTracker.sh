#!/bin/bash
set -euo pipefail

routes_dir="${TIMELINE_ROUTES:-${XDG_DATA_HOME:-$HOME/.local/share}/life-timeline/routes}"
umask 077
package='com.example.locationtracker'
listing=$(adb shell -T run-as "$package" ls files/walks)
mkdir -p "$routes_dir"
temporary=''
trap 'if [[ -n "$temporary" ]]; then rm -f -- "$temporary"; fi' EXIT
count=0
while IFS= read -r name; do
    if [[ ! "$name" =~ ^[0-9]{1,18}-[0-9]+\.walk2?$ ]]; then
        continue
    fi
    temporary=$(mktemp "$routes_dir/.import.XXXXXXXX")
    adb shell -T run-as "$package" cat "files/walks/$name" < /dev/null > "$temporary"
    if [[ ! -s "$temporary" ]]; then
        rm -f -- "$temporary"
        temporary=''
        continue
    fi
    if ! cmp -s -- "$temporary" "$routes_dir/$name"; then
        mv -T -- "$temporary" "$routes_dir/$name"
        count=$((count + 1))
    else
        rm -f -- "$temporary"
    fi
    temporary=''
done <<< "$listing"
printf 'Copied %s new or updated walk recordings.\n' "$count"
