#!/bin/sh

export LC_ALL=C

bluetoothctl show 2>/dev/null | grep -q 'Powered: yes' || exit 0
devices=$(bluetoothctl devices Connected 2>/dev/null) || exit 0

device_labels=
while read -r entry address name; do
    [ "$entry" = Device ] || continue

    # Keep device names from being interpreted as Polybar formatting tags.
    name=$(printf '%s' "${name:-$address}" | sed 's/[[:cntrl:]]//g; s/%{/% {/g')

    percentage=$(bluetoothctl info "$address" 2>/dev/null | awk '
        $1 == "Connected:" { connected = ($2 == "yes") }
        $1 == "Battery" && $2 == "Percentage:" && $NF ~ /^\([0-9]+\)$/ {
            value = substr($NF, 2, length($NF) - 2)
        }
        END {
            if (connected && value != "" && value + 0 <= 100) print value
        }
    ')
    device_labels="${device_labels}${device_labels:+, }${name}${percentage:+ ${percentage}%}"
done <<EOF
$devices
EOF

printf ' %s\n' "${device_labels:-No devices}"
