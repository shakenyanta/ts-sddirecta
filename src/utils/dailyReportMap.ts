import { dailyReportRows, type DailyReportRecord } from './dailyReport';

export type MapDatum = 'world' | 'tokyo';
export interface MapPoint { latitude: number; longitude: number }
export interface DailyReportMapRoute { points: MapPoint[]; unpositioned: string[] }

function coordinate(raw: string, longitude: boolean, name: string): number {
    if (!(longitude ? /^[01]\d{7}$/ : /^\d{6}$/).test(raw)) {
        throw new Error(`${name}の座標が不正です。`);
    }
    const value = longitude ? raw.slice(1) : raw;
    const degrees = Number(value.slice(0, -4));
    const minutes = Number(value.slice(-4, -2));
    const seconds = Number(value.slice(-2));
    const decimal = degrees + minutes / 60 + seconds / 3600;
    if (minutes >= 60 || seconds >= 60 || decimal > (longitude ? 180 : 90)) {
        throw new Error(`${name}の座標が範囲外です。`);
    }
    return decimal;
}

export function dailyReportMapRoute(bytes: Uint8Array, record: DailyReportRecord, datum: MapDatum): DailyReportMapRoute {
    if (datum !== 'world' && datum !== 'tokyo') throw new Error('測地系の指定が不正です。');
    const base = dailyReportRows(bytes, record);
    const sources = [{ name: '乗車', longitude: base[1].content, latitude: base[2].content }];
    for (let index = 1; index <= record.stopCount; index++) {
        const rows = dailyReportRows(bytes, record, index);
        sources.push({ name: `立寄${index}`, longitude: rows[4].content, latitude: rows[5].content });
    }
    sources.push({ name: '降車', longitude: base[4].content, latitude: base[5].content });
    const unpositioned: string[] = [];
    const points = sources.map(source => {
        const longitude = coordinate(source.longitude, true, `${source.name}:経度`);
        const latitude = coordinate(source.latitude, false, `${source.name}:緯度`);
        if (source.longitude[0] === '0') unpositioned.push(source.name);
        if (datum === 'world') return { latitude, longitude };
        // 日本測地系→世界測地系の簡易変換（測量用の厳密変換ではない）。
        // 出典：https://www.nabunken.go.jp/nabunkenblog/2020/11/location.html
        return {
            latitude: latitude - 0.00010695 * latitude + 0.000017464 * longitude + 0.0046017,
            longitude: longitude - 0.000046038 * latitude - 0.000083043 * longitude + 0.010040,
        };
    });
    if (points.some(point => !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)
        || point.latitude < 0 || point.latitude > 90 || point.longitude < 0 || point.longitude > 180)) {
        throw new Error('測地系変換後の座標が範囲外です。');
    }
    return { points, unpositioned };
}
