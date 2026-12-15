#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

device=/dev/disk/by-id/usb-Garmin_VVA3_Flash-0:0
if [[ ! -b "$device" ]]; then
    echo "Connect the vívoactive 3 by USB and wait for its GARMIN drive." >&2
    exit 1
fi

./build.sh "$@"
mountpoint=$(findmnt --noheadings --output TARGET --source "$device" --first-only || :)
if [[ -z "$mountpoint" ]]; then
    udisksctl mount -b "$device"
    mountpoint=$(findmnt --noheadings --output TARGET --source "$device" --first-only)
fi
apps="$mountpoint/GARMIN/APPS"
if [[ ! -d "$apps" ]]; then
    echo "The mounted vívoactive 3 has no GARMIN/APPS directory." >&2
    exit 1
fi
pending=$(mktemp "$apps/.agenda.XXXXXX")
trap 'if [[ -f "$pending" ]]; then rm -- "$pending"; fi' EXIT
cp -- .build/Calendar.prg "$pending"
cmp -- .build/Calendar.prg "$pending"
sync "$pending"
mv -f -- "$pending" "$apps/CALENDAR.PRG"
sync -f "$apps"
cmp -- .build/Calendar.prg "$apps/CALENDAR.PRG"
udisksctl unmount -b "$device"
echo "Day Agenda is ready. Unplug the watch and open it from the apps list."
