//! Google Maps directions URLs, restricted to numeric coordinates and pro edition.
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapPoint {
    latitude: f64,
    longitude: f64,
}

fn directions_url(points: &[MapPoint]) -> Result<String, String> {
    if !(2..=5).contains(&points.len()) {
        return Err("乗車・降車と最大3件の立寄を指定してください".into());
    }
    if points.iter().any(|point| {
        !point.latitude.is_finite()
            || !point.longitude.is_finite()
            || !(0.0..=90.0).contains(&point.latitude)
            || !(0.0..=180.0).contains(&point.longitude)
    }) {
        return Err("地図に渡す座標が不正です".into());
    }
    let position = |point: &MapPoint| format!("{:.7},{:.7}", point.latitude, point.longitude);
    let mut url = reqwest::Url::parse("https://www.google.com/maps/dir/")
        .map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("api", "1")
            .append_pair("origin", &position(&points[0]))
            .append_pair("destination", &position(&points[points.len() - 1]))
            .append_pair("travelmode", "driving");
        if points.len() > 2 {
            let stops = points[1..points.len() - 1]
                .iter()
                .map(position)
                .collect::<Vec<_>>()
                .join("|");
            query.append_pair("waypoints", &stops);
        }
    }
    Ok(url.to_string())
}

#[tauri::command]
pub async fn open_daily_report_map(points: Vec<MapPoint>) -> Result<(), String> {
    crate::daily_report::require_pro(crate::edition::current().edition)?;
    let url = directions_url(&points)?;
    let count = points.len();
    crate::diagnostics::record("INFO", &format!("daily report map opening points={count}"));
    let result = tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?;
    match &result {
        Ok(()) => crate::diagnostics::record("INFO", "daily report map opened"),
        Err(error) => crate::diagnostics::record(
            "WARN",
            &format!("daily report map open failed error={error}"),
        ),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(index: usize) -> MapPoint {
        MapPoint {
            latitude: 34.0 + index as f64 / 100.0,
            longitude: 135.0,
        }
    }

    #[test]
    fn directions_preserve_endpoint_and_waypoint_order() {
        for count in 2..=5 {
            let points = (0..count).map(point).collect::<Vec<_>>();
            let url = reqwest::Url::parse(&directions_url(&points).unwrap()).unwrap();
            assert_eq!(
                url.as_str().split('?').next().unwrap(),
                "https://www.google.com/maps/dir/"
            );
            let query = url
                .query_pairs()
                .collect::<std::collections::HashMap<_, _>>();
            assert_eq!(query["api"], "1");
            assert_eq!(query["travelmode"], "driving");
            assert_eq!(query["origin"], "34.0000000,135.0000000");
            assert_eq!(
                query["destination"],
                format!("{:.7},135.0000000", points[count - 1].latitude)
            );
            if count == 2 {
                assert!(!query.contains_key("waypoints"));
            } else {
                let stops = query["waypoints"].split('|').collect::<Vec<_>>();
                assert_eq!(stops.len(), count - 2);
                assert_eq!(stops[0], "34.0100000,135.0000000");
                assert_eq!(
                    stops[count - 3],
                    format!("{:.7},135.0000000", points[count - 2].latitude)
                );
            }
        }
    }

    #[test]
    fn rejects_invalid_counts_and_coordinates() {
        for count in [0, 1, 6] {
            assert!(directions_url(&(0..count).map(point).collect::<Vec<_>>()).is_err());
        }
        for (latitude, longitude) in [
            (f64::NAN, 135.0),
            (34.0, f64::INFINITY),
            (-1.0, 135.0),
            (91.0, 135.0),
            (34.0, -1.0),
            (34.0, 181.0),
        ] {
            assert!(directions_url(&[
                point(0),
                MapPoint {
                    latitude,
                    longitude
                }
            ])
            .is_err());
        }
    }
}
