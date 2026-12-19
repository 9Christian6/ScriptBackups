use crate::location_tracker;
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, Utc};
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    process::Command,
};
use walkdir::WalkDir;

#[derive(Clone, Serialize)]
pub struct Media {
    pub id: String,
    pub name: String,
    pub video: bool,
    pub converted: bool,
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    pub timestamp: NaiveDateTime,
}

type RouteSegments = Vec<Vec<[f64; 2]>>;

#[derive(Clone, Serialize)]
pub struct Route {
    pub id: String,
    pub name: String,
    pub segments: RouteSegments,
    pub filename: String,
    #[serde(skip)]
    pub path: PathBuf,
}

#[derive(Default, Serialize)]
pub struct Day {
    pub photos: Vec<String>,
    pub journal: Vec<String>,
    pub routes: Vec<String>,
}

#[derive(Default)]
pub struct Index {
    pub days: BTreeMap<NaiveDate, Day>,
    pub media: HashMap<String, Media>,
    pub routes: HashMap<String, Route>,
    pub undated: Vec<String>,
    pub warnings: Vec<String>,
}

pub struct Sources {
    pub photos: PathBuf,
    pub journal: PathBuf,
    pub routes: PathBuf,
}

fn files(root: &Path) -> impl Iterator<Item = walkdir::DirEntry> + '_ {
    WalkDir::new(root)
        .follow_root_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            entry.depth() == 0 || (!name.starts_with('.') && name != "thumbnails")
        })
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
}

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
}

fn file_id(path: &Path, meta: &fs::Metadata) -> String {
    let mut hash = DefaultHasher::new();
    path.hash(&mut hash);
    meta.modified().ok().hash(&mut hash);
    meta.len().hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn camera_date(name: &str, pattern: &Regex) -> Option<NaiveDateTime> {
    let capture = pattern.captures(name)?;
    let date = NaiveDate::parse_from_str(&capture[1], "%Y%m%d").ok()?;
    match capture.get(2) {
        Some(time) => {
            let timestamp = NaiveDateTime::parse_from_str(
                &format!("{} {}", &capture[1], time.as_str()),
                "%Y%m%d %H%M%S",
            )
            .ok()?;
            if name.starts_with("PXL_") {
                return Some(timestamp.and_utc().with_timezone(&Local).naive_local());
            }
            Some(timestamp)
        }
        None => date.and_hms_opt(0, 0, 0),
    }
}

fn metadata_date(row: &Value) -> Option<NaiveDateTime> {
    [
        "DateTimeOriginal",
        "CreationDate",
        "MediaCreateDate",
        "CreateDate",
    ]
    .into_iter()
    .filter_map(|field| row[field].as_str())
    .find_map(|value| NaiveDateTime::parse_from_str(value.get(..19)?, "%Y-%m-%d %H:%M:%S").ok())
}

fn media_dates(paths: &[&Path]) -> std::io::Result<HashMap<PathBuf, NaiveDateTime>> {
    let mut dates = HashMap::new();
    for batch in paths.chunks(256) {
        let output = Command::new("exiftool")
            .args([
                "-j",
                "-q",
                "-api",
                "QuickTimeUTC=1",
                "-d",
                "%Y-%m-%d %H:%M:%S",
                "-DateTimeOriginal",
                "-CreationDate",
                "-MediaCreateDate",
                "-CreateDate",
            ])
            .args(batch)
            .output()?;
        // ExifTool can report a bad file while returning valid metadata for the rest.
        let rows: Vec<Value> =
            serde_json::from_slice(&output.stdout).map_err(std::io::Error::other)?;
        dates.extend(rows.iter().filter_map(|row| {
            Some((
                PathBuf::from(row["SourceFile"].as_str()?),
                metadata_date(row)?,
            ))
        }));
    }
    Ok(dates)
}

fn journal_entries(text: &str) -> Vec<(NaiveDate, String)> {
    let lines: Vec<_> = text.lines().collect();
    let divider = |line: &str| {
        let line = line.trim();
        line.len() >= 3 && line.bytes().all(|c| c == b'-')
    };
    let headings: Vec<_> = lines
        .windows(3)
        .enumerate()
        .filter_map(|(i, part)| {
            if divider(part[0]) && divider(part[2]) {
                Some((
                    i,
                    NaiveDate::parse_from_str(part[1].trim(), "%d.%m.%Y").ok()?,
                ))
            } else {
                None
            }
        })
        .collect();
    headings
        .iter()
        .enumerate()
        .filter_map(|(pos, &(i, date))| {
            let end = headings.get(pos + 1).map_or(lines.len(), |&(next, _)| next);
            let entry = lines.get(i + 3..end)?.join("\n");
            let entry = entry.trim();
            (!entry.is_empty()).then(|| (date, entry.to_owned()))
        })
        .collect()
}

fn point(lon: &str, lat: &str) -> Option<[f64; 2]> {
    let lon: f64 = lon.trim().parse().ok()?;
    let lat: f64 = lat.trim().parse().ok()?;
    ((-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat)).then_some([lon, lat])
}

fn route_dates(text: &str) -> Option<NaiveDate> {
    let text = text.trim();
    DateTime::parse_from_rfc3339(text)
        .map(|time| time.with_timezone(&Local).date_naive())
        .or_else(|_| NaiveDate::parse_from_str(text, "%Y-%m-%d"))
        .ok()
}

fn read_route(text: &str) -> Option<(RouteSegments, Vec<NaiveDate>)> {
    let doc = roxmltree::Document::parse(text).ok()?;
    let mut segments: Vec<Vec<[f64; 2]>> = Vec::new();
    for node in doc.descendants().filter(|node| node.is_element()) {
        match node.tag_name().name() {
            "trkseg" | "rte" => segments.push(
                node.children()
                    .filter_map(|child| point(child.attribute("lon")?, child.attribute("lat")?))
                    .collect(),
            ),
            "LineString" => segments.push(
                node.children()
                    .find(|child| child.has_tag_name("coordinates"))
                    .and_then(|child| child.text())
                    .unwrap_or_default()
                    .split_whitespace()
                    .filter_map(|pair| {
                        let mut parts = pair.split(',');
                        point(parts.next()?, parts.next()?)
                    })
                    .collect(),
            ),
            "Track" => segments.push(
                node.children()
                    .filter(|child| child.tag_name().name() == "coord")
                    .filter_map(|child| {
                        let mut parts = child.text()?.split_whitespace();
                        point(parts.next()?, parts.next()?)
                    })
                    .collect(),
            ),
            _ => {}
        }
    }
    segments.retain(|segment| !segment.is_empty());
    let mut dates: Vec<_> = doc
        .descendants()
        .filter(|node| {
            let name = node.tag_name().name();
            name == "when"
                || (name == "time"
                    && node.parent().is_some_and(|parent| {
                        matches!(parent.tag_name().name(), "trkpt" | "rtept")
                    }))
        })
        .filter_map(|node| route_dates(node.text()?))
        .collect();
    if dates.is_empty() {
        dates.extend(
            doc.descendants()
                .filter(|node| {
                    node.has_tag_name("time")
                        && node
                            .parent()
                            .is_some_and(|parent| parent.has_tag_name("metadata"))
                })
                .filter_map(|node| route_dates(node.text()?)),
        );
    }
    dates.sort_unstable();
    dates.dedup();
    (!segments.is_empty()).then_some((segments, dates))
}

pub fn scan(sources: &Sources, old_media: &HashMap<String, Media>) -> Index {
    let mut index = Index::default();
    let camera_pattern = Regex::new(r"(?:^|[_-])((?:19|20)\d{6})(?:[_-](\d{6}))?").unwrap();
    let route_pattern = Regex::new(r"((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})").unwrap();
    if !sources.photos.is_dir() {
        index
            .warnings
            .push("The photo folder could not be opened.".into());
    }
    let mut new_media = Vec::new();
    for entry in files(&sources.photos) {
        let path = entry.into_path();
        let ext = extension(&path);
        let video = matches!(ext.as_str(), "mp4" | "mov" | "webm" | "m4v");
        let converted = matches!(ext.as_str(), "heic" | "heif" | "dng" | "tif" | "tiff");
        if !video
            && !converted
            && !matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif"
            )
        {
            continue;
        }
        let Ok(meta) = path.metadata() else { continue };
        let id = file_id(&path, &meta);
        if let Some(media) = old_media.get(&id) {
            index.media.insert(id, media.clone());
            continue;
        }
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let fallback = camera_date(&name, &camera_pattern).or_else(|| {
            Some(
                DateTime::<Utc>::from(meta.modified().ok()?)
                    .with_timezone(&Local)
                    .naive_local(),
            )
        });
        if let Some(timestamp) = fallback {
            new_media.push(Media {
                id,
                name,
                video,
                converted,
                path,
                timestamp,
            });
        }
    }
    match media_dates(
        &new_media
            .iter()
            .map(|media| media.path.as_path())
            .collect::<Vec<_>>(),
    ) {
        Ok(dates) => {
            for media in &mut new_media {
                if let Some(date) = dates.get(&media.path) {
                    media.timestamp = *date;
                }
            }
        }
        Err(error) => {
            eprintln!("Could not read media metadata: {error}");
            index
                .warnings
                .push("Some capture dates use filenames or modification times.".into());
        }
    }
    index
        .media
        .extend(new_media.into_iter().map(|media| (media.id.clone(), media)));
    for media in index.media.values() {
        index
            .days
            .entry(media.timestamp.date())
            .or_default()
            .photos
            .push(media.id.clone());
    }
    for day in index.days.values_mut() {
        day.photos.sort_unstable_by(|a, b| {
            index.media[b]
                .timestamp
                .cmp(&index.media[a].timestamp)
                .then_with(|| a.cmp(b))
        });
    }
    match fs::read_to_string(&sources.journal) {
        Ok(text) => {
            for (date, entry) in journal_entries(&text) {
                index.days.entry(date).or_default().journal.push(entry);
            }
        }
        Err(_) => index
            .warnings
            .push("The journal could not be opened.".into()),
    }
    let mut skipped = 0;
    for entry in files(&sources.routes) {
        let path = entry.into_path();
        let ext = extension(&path);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let native = matches!(ext.as_str(), "walk" | "walk2");
        let started = native
            .then(|| location_tracker::start_time(&stem))
            .flatten();
        let parsed = match ext.as_str() {
            "gpx" | "kml" => fs::read_to_string(&path)
                .ok()
                .and_then(|xml| read_route(&xml)),
            "walk" | "walk2" => fs::read(&path)
                .ok()
                .and_then(|bytes| location_tracker::points(&bytes, ext == "walk2").ok())
                .map(|points| {
                    (
                        vec![points],
                        started.iter().map(|time| time.date()).collect(),
                    )
                }),
            _ => continue,
        };
        let Ok(meta) = path.metadata() else { continue };
        let Some((segments, mut dates)) = parsed else {
            skipped += 1;
            continue;
        };
        if dates.is_empty()
            && !native
            && let Some(parts) = route_pattern.captures(&stem)
            && let Ok(date) = NaiveDate::parse_from_str(
                &format!("{}-{}-{}", &parts[1], &parts[2], &parts[3]),
                "%Y-%m-%d",
            )
        {
            dates.push(date);
        }
        let id = file_id(&path, &meta);
        if dates.is_empty() {
            index.undated.push(id.clone());
        }
        for date in dates {
            index.days.entry(date).or_default().routes.push(id.clone());
        }
        index.routes.insert(
            id.clone(),
            Route {
                id,
                name: started.map_or_else(
                    || stem.into_owned(),
                    |time| format!("Walk at {}", time.format("%H:%M")),
                ),
                segments,
                filename: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                path,
            },
        );
    }
    if skipped > 0 {
        index
            .warnings
            .push(format!("{skipped} route export(s) could not be read."));
    }
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_duplicate_journal_headings_and_keeps_body_dates() {
        let entries = journal_entries(
            "----\n19.12.2026\n----\nFirst\n18.12.2026\nText\n----\n19.12.2026\n----\nSecond",
        );
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].1, "First\n18.12.2026\nText");
        assert_eq!(entries[0].0, entries[1].0);
    }

    #[test]
    fn reads_gpx_and_namespaced_kml() {
        let (segments, dates) = read_route(r#"<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="51" lon="11"><time>2026-12-19T13:00:00Z</time></trkpt><trkpt lat="52" lon="12"/></trkseg></trk></gpx>"#).unwrap();
        assert_eq!(segments, vec![vec![[11.0, 51.0], [12.0, 52.0]]]);
        assert_eq!(dates.len(), 1);
        let (segments, _) = read_route(r#"<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString><coordinates>11,51,10 12,52,15</coordinates></LineString></Placemark></kml>"#).unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0][1], [12.0, 52.0]);
    }
}
