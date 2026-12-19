# Life Timeline

Launch Life Timeline with `~/Bin/LifeTimeline.sh`. The launcher starts a user systemd service and opens a Brave app window at http://127.0.0.1:4001/. The first scan may take a few seconds. After new files are copied in, allow up to a minute for the server to rescan, then reload the window.

The timeline groups photos, videos, journal entries and walking routes by local date. Use the sidebar or the month picker to jump through the library. Select a thumbnail to open the viewer, where the left and right arrow keys move through that day. Choose **Original** to save the source file. Video playback depends on Brave's codec support.

| Source | Default | Environment override |
| --- | --- | --- |
| Photos and videos | `~/Pictures/Pixel` | `TIMELINE_PHOTOS` |
| Journal | `~/Documents/Tagebuch.txt` | `TIMELINE_JOURNAL` |
| Walking routes | `~/.local/share/life-timeline/routes/` | `TIMELINE_ROUTES` |
| Thumbnail cache | `~/.cache/life-timeline/` | `TIMELINE_CACHE` |

With the Pixel connected over USB and ADB authorized, run `./launch/ImportLocationTracker.sh` from this project to copy new or updated Location Tracker recordings. The importer uses Android’s `run-as` for the installed debuggable app and leaves the phone files in place. The timeline displays each native `.walk` or `.walk2` recording by its local start date.

The walking routes folder also accepts GPX tracks and routes, and KML line strings and tracks. Copy exported files or subfolders there. The app uses track timestamps first, then a date in the filename such as `2026-12-19`. Walks without a date appear in **Undated walks**. Route previews work offline and show the shape of the walk. The green and rust-colored dots mark the start and end.

Source files are read in place. Thumbnails are generated locally with ImageMagick or FFmpeg, and ExifTool supplies photo capture dates. The Calendar link opens the existing calendar web address while its service is running.

To rebuild, run `cargo build --release` in this directory, then run `systemctl --user restart life-timeline.service` if the service is already running. The unit and launcher templates are in `launch/`.
