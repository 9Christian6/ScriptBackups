# Standalone calendar plan

- [x] Identify the phone calendar and its former Nextcloud account.
- [x] Preserve the phone export and desktop calendar caches in `~/Documents/Phone calendar backup 2026-12-12 xj8crelz/`.
- [x] Inspect recoverable calendar data, including offline changes and recurring events. The larger cache overlaps 3,265 event UIDs with a July 2026 Nextcloud database found at `~/Opt/Calendar/oldNextcloudData.db`. Both original caches and their extracted iCalendar copies are retained in the backup folder.
- [x] Download and build RustiCal, a standalone Rust CalDAV service with SQLite storage.
- [x] Configure and test the RustiCal service and authenticated access. Separate desktop and phone app tokens are in the private `data` directory. The server listens on port 4000 using HTTP on the local network.
- [x] Implement a Nextcloud Calendar-style interface with day, week, and month views, connected to the same calendar service. Timed non-recurring events support creation, editing and deletion. All-day and recurring events are view-only in this interface.
- [x] Import the recovered desktop caches as separate collections without modifying the original backups. Thirteen local recurrence end times were converted to UTC. Four historical events had recurrence end dates before their start dates and were imported as individual events with the original rule retained in `X-RECOVERY-ORIGINAL-RRULE`; original copies remain in the `needs-review` file.
- [x] Test discovery, event creation, modification, deletion and stale-edit rejection. Exercise the interface in headless Brave.
- [x] Configure the service to start when the user logs in and add the Brave launcher at `~/Bin/Calendar.sh`.
- [ ] Add the new CalDAV account in One Calendar on the phone using the phone token and enable HTTP in One Calendar if needed. The service and credentials use unencrypted HTTP on the local network.
- [ ] Verify bidirectional synchronization on the phone and desktop and remove the test event.
- [ ] Confirm OneCalendar completes synchronization after repeated deletion requests were stopped. Seven affected events were restored from the server trash. Four test events were subsequently deleted at the user's request. Event deletion is enabled for normal two-way sync. A database backup from before recovery is in the private data directory.
- [ ] Recover and verify events that exist only in OneCalendar's old Nextcloud cache. The phone's private app database is not accessible through ordinary ADB, and the per-event exporter remains incomplete.
- [ ] Keep the original account pointed at its unavailable server until a complete backup exists. Inspection of OneCalendar's installed sync code shows that it compares server calendars and event URLs with the local cache and can remove missing entries; its send path selects appointments marked for synchronization. A new empty Nextcloud instance would not safely recover the full cached calendar.
