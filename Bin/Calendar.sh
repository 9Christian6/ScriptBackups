#!/bin/bash
set -e

systemctl --user start standalone-calendar.service

for attempt in {1..30}; do
    if curl --silent --fail http://127.0.0.1:4000/ping >/dev/null; then
        exec brave-browser --new-window --app='http://127.0.0.1:4000/calendar/'
    fi
    sleep 1
done

echo 'Calendar server did not start. Check: systemctl --user status standalone-calendar.service' >&2
exit 1
