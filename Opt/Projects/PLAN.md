# Life Timeline plan

- Build a Rust web service on loopback with an original photo-first layout inspired by the chronological browsing in Nextcloud Photos.
- Index the Pixel backup recursively, using embedded capture dates where available and camera filenames or modification times as fallbacks. Generate and cache thumbnails on demand and open full photos and videos in a viewer.
- Parse the journal's dashed date headings and link entries to photo days. Include days that only have journal entries.
- Inspect the Location Tracker source and import its native walk recordings from the Pixel through ADB. Read native, GPX and KML files from a configurable directory, group them by local date, and provide an offline route preview and original file download. Keep undated exports accessible.
- Install a user systemd service and a Brave launcher following the calendar's startup pattern on a separate port.
- Verify the live gallery and journal, verify imported walks and test GPX and KML with fixtures, and exercise the launcher.

## Verification

- Indexed 2,741 media items, 358 journal entries and 42 native recordings from the Pixel.
- Checked JPEG, HEIC, DNG and video thumbnails, HEIC and DNG previews, and video byte-range serving.
- Tested the timeline, photo viewer, journal, month picker, a native walk preview, and a GPX download in Brave. Verified GPX and KML fixtures and both native formats.
- Opened the installed launcher in the desktop Brave session and verified that repeating the Pixel import copies no duplicate files.

## Desktop updates

- Put a zoomable OpenStreetMap basemap behind walk routes and keep the route visible when tiles fail.
- Add a persistent newest-first or oldest-first order for the Timeline view and persistent Light and Dark appearance controls with separate palettes and CustomJetBrains as the default.
- Launch the dedicated Brave profile from i3 startup with class `Timeline` and tile it on workspace 14.
- Trigger the existing photo folder pair from the **Sync photos** button using FolderSync's supported Android deep link.

Verified the updated timeline and both theme palettes in Brave, including reload persistence, map placement and attribution with test tiles, and FolderSync dispatch with a simulated ADB response. Verified that the real pair-specific link resolves to FolderSync on the connected Pixel and that i3 tiles the Timeline window on workspace 14.
