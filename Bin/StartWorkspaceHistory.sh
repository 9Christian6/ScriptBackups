#!/bin/bash
set -e

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}"
lock_dir="${XDG_RUNTIME_DIR:-$state_dir}"
mkdir -p -- "$state_dir" "$lock_dir"

# Give the previous server time to exit when i3 restarts.
nohup flock --no-fork --timeout 3 --conflict-exit-code 0 \
    "$lock_dir/workspace-history.lock" "$script_dir/WorkspaceHistory/workspace_history_server.py" \
    </dev/null >>"$state_dir/workspace-history.log" 2>&1 &
