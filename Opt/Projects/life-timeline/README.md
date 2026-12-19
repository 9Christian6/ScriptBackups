# Life Timeline

Launch Life Timeline with `~/Bin/LifeTimeline.sh`. The launcher starts a user systemd service and opens a Brave app window at http://127.0.0.1:4001/. The first scan may take a few seconds. After new files are copied in, allow up to a minute for the server to rescan, then reload the window.

The timeline groups photos, videos, journal entries and walking routes by local date. Use the sidebar or the month picker to jump through the library. **Journal** shows full entries with thumbnail links to that day's photos and videos. Select a thumbnail to open the viewer, where the left and right arrow keys move through that day. Choose **Original** to save the source file. Video playback depends on Brave's codec support. In **Timeline**, use **Sort by date** to switch between newest and oldest first.

Use **Dark mode** in the sidebar to switch between light and dark. Open **Appearance** to customize each mode’s background, text and accent colors or enter an installed font family. The default is CustomJetBrains, the font configured in Kitty. Brave remembers your changes in Timeline's own profile.

| Source | Default | Environment override |
| --- | --- | --- |
| Photos and videos | `~/Pictures/Pixel` | `TIMELINE_PHOTOS` |
| Journal | `~/Documents/Tagebuch.txt` | `TIMELINE_JOURNAL` |
| Walking routes | `~/.local/share/life-timeline/routes/` | `TIMELINE_ROUTES` |
| Thumbnail cache | `~/.cache/life-timeline/` | `TIMELINE_CACHE` |

With the Pixel connected over USB and ADB authorized, run `./launch/ImportLocationTracker.sh` from this project to copy new or updated Location Tracker recordings. The importer uses Android’s `run-as` for the installed debuggable app and leaves the phone files in place. The timeline displays each native `.walk` or `.walk2` recording by its local start date.

The walking routes folder also accepts GPX tracks and routes, and KML line strings and tracks. Copy exported files or subfolders there. The app uses track timestamps first, then a date in the filename such as `2026-12-19`. Walks without a date appear in **Undated walks**. Walks open on a pannable, zoomable [OpenStreetMap](https://www.openstreetmap.org/copyright) basemap. Brave requests tiles for the area being viewed. The route line is drawn locally and stays visible if the tile service is unavailable. The green and rust-colored dots mark the start and end.

**Sync photos** sends the configured FolderSync photo-pair action to the USB-connected Pixel through ADB. FolderSync handles the transfer and shows its progress on the phone. After it completes, allow up to a minute for the server to rescan, then reload Timeline.

To configure a new installation, enable deep links under FolderSync **Settings → Automation**. Open the photo folder pair's **Automation** tab, then save its **Sync** link in `~/.config/life-timeline/foldersync-url` with user-only permissions. Keep this installation-specific link out of version control.

On i3, `~/Bin/Startupi3.sh` starts the launcher. Brave runs with class `Timeline` in its own local profile, and i3 tiles it on workspace 14.

Source files are read in place. Thumbnails are generated locally with ImageMagick or FFmpeg, and ExifTool supplies photo capture dates. The Calendar link opens the existing calendar web address while its service is running.

## Installation

The supplied service expects the project in `~/Opt/Projects/life-timeline`. Install Rust, ImageMagick, FFmpeg and ExifTool to build and run the server. The launcher also uses Brave, curl and user systemd.

From the project directory:

```sh
cargo build --release
mkdir -p ~/.config/systemd/user ~/Bin
install -m 644 launch/life-timeline.service ~/.config/systemd/user/life-timeline.service
install -m 755 launch/LifeTimeline.sh ~/Bin/LifeTimeline.sh
systemctl --user daemon-reload
~/Bin/LifeTimeline.sh
```

After rebuilding an installed version, restart it with `systemctl --user restart life-timeline.service`.
