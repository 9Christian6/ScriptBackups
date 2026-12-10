#!/usr/bin/env bash
# Ensure consistent decimal formatting regardless of system locale
export LC_NUMERIC=C

# 1. Detect the default network interface
IFACE=$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}' | head -n 1)
if [ -z "$IFACE" ]; then
    # Fallback to the first non-loopback interface
    IFACE=$(ls /sys/class/net 2>/dev/null | grep -v lo | head -n 1)
fi
if [ -z "$IFACE" ]; then
    echo "No network interface found"
    exit 1
fi

# 2. Define state and history files (scoped to user to avoid permission issues)
STATE_FILE="/tmp/net_tooltip_state_$(id -u)"
HIST_FILE="/tmp/net_tooltip_hist_$(id -u)"

# 3. Read current byte counters
RX=$(cat /sys/class/net/$IFACE/statistics/rx_bytes 2>/dev/null || echo 0)
TX=$(cat /sys/class/net/$IFACE/statistics/tx_bytes 2>/dev/null || echo 0)
NOW=$(date +%s)

# 4. Calculate speeds based on the last run
LAST_NOW=0; LAST_RX=0; LAST_TX=0; LAST_RX_SPEED=0; LAST_TX_SPEED=0
if [ -f "$STATE_FILE" ]; then
    read LAST_NOW LAST_RX LAST_TX LAST_RX_SPEED LAST_TX_SPEED < "$STATE_FILE"
fi

DT=$((NOW - LAST_NOW))
if [ "$DT" -gt 0 ]; then
    # Check for counter reset (e.g., interface restart)
    if [ "$RX" -ge "$LAST_RX" ] && [ "$TX" -ge "$LAST_TX" ]; then
        RX_SPEED=$(( (RX - LAST_RX) / DT ))
        TX_SPEED=$(( (TX - LAST_TX) / DT ))
    else
        RX_SPEED=0; TX_SPEED=0
    fi
else
    # If called multiple times in the same second, reuse last speed to avoid spikes
    RX_SPEED=$LAST_RX_SPEED
    TX_SPEED=$LAST_TX_SPEED
fi

# 5. Update state and append to history
echo "$NOW $RX $TX $RX_SPEED $TX_SPEED" > "$STATE_FILE"
echo "$RX_SPEED $TX_SPEED" >> "$HIST_FILE"

# Keep only the last 300 lines (5 minutes if called every 1 second)
tail -n 300 "$HIST_FILE" > "${HIST_FILE}.tmp" && mv "${HIST_FILE}.tmp" "$HIST_FILE"

# 6. Format speeds for display (B/s, KB/s, MB/s, GB/s)
format_speed() {
    local speed=$1
    if [ "$speed" -ge 1073741824 ]; then
        awk "BEGIN {printf \"%.1f GB/s\", $speed/1073741824}"
    elif [ "$speed" -ge 1048576 ]; then
        awk "BEGIN {printf \"%.1f MB/s\", $speed/1048576}"
    elif [ "$speed" -ge 1024 ]; then
        awk "BEGIN {printf \"%.0f KB/s\", $speed/1024}"
    else
        echo "${speed} B/s"
    fi
}

RX_FMT=$(format_speed $RX_SPEED)
TX_FMT=$(format_speed $TX_SPEED)

# 7. Generate the 30-character wide sparkline graphs using awk
GRAPHS=$(awk -v width=30 '
BEGIN {
    blocks = "▁▂▃▄▅▆▇█"
    split("", rx); split("", tx)
}
{
    rx[NR] = $1; tx[NR] = $2; n = NR
}
END {
    if (n == 0) {
        for(i=1; i<=width; i++) { rx_g = rx_g "▁"; tx_g = tx_g "▁" }
        printf "D: %s\nU: %s\n", rx_g, tx_g; exit
    }

    # Downsample or pad to exactly 30 characters
    if (n <= width) {
        pad = width - n
        for (i=1; i<=width; i++) {
            if (i <= pad) { drx[i] = 0; dtx[i] = 0 }
            else { idx = i - pad; drx[i] = rx[idx]; dtx[i] = tx[idx] }
        }
    } else {
        for (i=1; i<=width; i++) {
            start = int((i-1) * n / width) + 1
            end = int(i * n / width)
            if (end < start) end = start
            sum_rx = 0; sum_tx = 0; count = 0
            for (j=start; j<=end; j++) { sum_rx += rx[j]; sum_tx += tx[j]; count++ }
            drx[i] = (count > 0) ? sum_rx / count : 0
            dtx[i] = (count > 0) ? sum_tx / count : 0
        }
    }

    # Find min/max for scaling
    min_rx = drx[1]; max_rx = drx[1]; min_tx = dtx[1]; max_tx = dtx[1]
    for (i=2; i<=width; i++) {
        if (drx[i] < min_rx) min_rx = drx[i]; if (drx[i] > max_rx) max_rx = drx[i]
        if (dtx[i] < min_tx) min_tx = dtx[i]; if (dtx[i] > max_tx) max_tx = dtx[i]
    }

    # Map values to Unicode block characters
    rx_g = ""; tx_g = ""
    for (i=1; i<=width; i++) {
        if (max_rx == min_rx) { idx = (max_rx == 0) ? 1 : 4 } 
        else { idx = int((drx[i] - min_rx) / (max_rx - min_rx) * 7) + 1 }
        if (idx < 1) idx = 1; if (idx > 8) idx = 8
        rx_g = rx_g substr(blocks, idx, 1)

        if (max_tx == min_tx) { idx = (max_tx == 0) ? 1 : 4 } 
        else { idx = int((dtx[i] - min_tx) / (max_tx - min_tx) * 7) + 1 }
        if (idx < 1) idx = 1; if (idx > 8) idx = 8
        tx_g = tx_g substr(blocks, idx, 1)
    }
    printf "D: %s\nU: %s\n", rx_g, tx_g
}' "$HIST_FILE")

# 8. Final Output
echo "↓ $RX_FMT  ↑ $TX_FMT"
echo "$GRAPHS"
