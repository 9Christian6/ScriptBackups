use chrono::{DateTime, Local, NaiveDateTime};
use std::io::{self, ErrorKind, Read};

const SCALE: f64 = 100_000.0;

pub fn start_time(stem: &str) -> Option<NaiveDateTime> {
    let (millis, suffix) = stem.split_once('-')?;
    if suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(
        DateTime::from_timestamp_millis(millis.parse().ok()?)?
            .with_timezone(&Local)
            .naive_local(),
    )
}

fn signed_delta(input: &mut &[u8]) -> io::Result<i32> {
    let mut value = 0u32;
    for shift in (0..=28).step_by(7) {
        let mut byte = [0];
        input.read_exact(&mut byte)?;
        let byte = byte[0];
        if shift == 28 && byte > 0x0f {
            break;
        }
        value |= u32::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(((value >> 1) as i32) ^ -((value & 1) as i32));
        }
    }
    Err(io::Error::other("Invalid Location Tracker delta"))
}

fn next_point(input: &mut &[u8], previous: [i32; 2], timed: bool) -> io::Result<[i32; 2]> {
    let latitude = previous[1].checked_add(signed_delta(input)?);
    let longitude = previous[0].checked_add(signed_delta(input)?);
    if timed && signed_delta(input)? < 0 {
        return Err(io::Error::other("Location Tracker time moved backwards"));
    }
    match (longitude, latitude) {
        (Some(lon @ -18_000_000..=18_000_000), Some(lat @ -9_000_000..=9_000_000)) => {
            Ok([lon, lat])
        }
        _ => Err(io::Error::other("Invalid Location Tracker coordinate")),
    }
}

pub fn points(mut input: &[u8], timed: bool) -> io::Result<Vec<[f64; 2]>> {
    let mut points = Vec::new();
    let mut previous = [0, 0];
    while !input.is_empty() {
        match next_point(&mut input, previous, timed && !points.is_empty()) {
            Ok(point) => {
                points.push(point.map(|coordinate| f64::from(coordinate) / SCALE));
                previous = point;
            }
            // The Android writer can be interrupted midway through its final point.
            Err(error) if error.kind() == ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(error),
        }
    }
    if points.len() < 2 {
        return Err(io::Error::other("Incomplete Location Tracker route"));
    }
    Ok(points)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_legacy_and_timed_deltas_and_ignores_an_incomplete_last_point() {
        assert_eq!(
            points(&[0, 0, 1, 2], false).unwrap(),
            vec![[0.0, 0.0], [0.00001, -0.00001]]
        );
        assert_eq!(
            points(&[0, 0, 1, 2, 20, 2, 1, 30, 0], true).unwrap(),
            vec![[0.0, 0.0], [0.00001, -0.00001], [0.0, 0.0]]
        );
        assert!(points(&[0, 0, 1, 2, 1], true).is_err());
    }
}
