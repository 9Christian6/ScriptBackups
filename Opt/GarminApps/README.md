# Day Agenda for Garmin vívoactive 3

Day Agenda opens to today. Swipe up or down to scroll the day's events. Swipe
left or right to change dates, or tap the arrows beside the date. Tap the date
to return to today. Tap an event for its time, location and notes. Swipe up or
down to scroll its details, or tap **Agenda** to go back. Press the side
button on the agenda to exit the app.

The watch reads an offline snapshot of the Personal calendar in
`~/Opt/standalone-calendar`. It includes all-day, multi-day, and recurring
events from seven days ago through 42 days ahead. Times are shown in
Europe/Berlin. To refresh after calendar changes, connect the watch and run

```bash
~/Opt/GarminApps/sync-watch.sh
```

The command rebuilds the snapshot, copies the app to the watch and unmounts the
USB drive. Unplug the watch and open **Day Agenda** from the apps list. Calendar
data is read locally from SQLite in read-only mode. The compiled app contains
event details, so keep the `.prg` file private.

## Build a copy without the watch

```bash
cd ~/Opt/GarminApps
./build.sh
```

The output is `.build/Calendar.prg`. Garmin's Connect IQ SDK needs the
`vivoactive3` device profile. The build looks for the SDK in
`~/.Garmin/ConnectIQ/current-sdk.cfg`, on PATH, or at `CONNECTIQ_SDK` if set.
It uses `icalendar` and `recurring-ical-events` from your existing Python
virtual environment. Set `CALENDAR_PYTHON` to select another Python. Run
`./build.sh --help` for the date range and calendar selection options.
