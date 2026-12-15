#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

config="$HOME/.Garmin/ConnectIQ/current-sdk.cfg"
sdk="${CONNECTIQ_SDK:-}"
if [[ -z "$sdk" && -r "$config" ]]; then
    sdk=$(< "$config")
fi
if [[ -n "$sdk" ]]; then
    compiler="$sdk/bin/monkeyc"
else
    compiler=monkeyc
fi
if ! command -v "$compiler" >/dev/null; then
    echo "Install the Garmin Connect IQ SDK or set CONNECTIQ_SDK to its directory." >&2
    exit 1
fi

mkdir -p .build
exec 9>.build/build.lock
flock 9
key="${CONNECTIQ_KEY:-$PWD/.build/developer_key.der}"
if [[ ! -s "$key" ]]; then
    if [[ -v CONNECTIQ_KEY ]]; then
        echo "CONNECTIQ_KEY does not point to a signing key." >&2
        exit 1
    fi
    openssl genrsa 2048 | openssl pkcs8 -topk8 -nocrypt -outform DER -out "$key.tmp"
    mv -- "$key.tmp" "$key"
fi
python="${CALENDAR_PYTHON:-$HOME/Opt/PythonEnvs/myVirtualEnv/bin/python}"
"$python" snapshot.py .build/snapshot "$@"
env -u DISPLAY "$compiler" -f monkey.jungle -d vivoactive3 -y "$key" -w -l 0 -r -O z -o .build/Calendar.prg
