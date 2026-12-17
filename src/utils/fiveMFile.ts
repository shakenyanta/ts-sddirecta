/** 5Mファイル名の日時・車番・管理番号を一覧表示用に整形する。 */
export function fiveMFileInfo(filename: string): { description: string; individualInfo: string } {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-(\d{8})-(\d{8})\.dat$/i.exec(filename);
    if (!match) return { description: '', individualInfo: '' };
    const [, year, month, day, hour, minute, second, fraction, carNumber, managementNumber] = match;
    return {
        description: '5Mファイル',
        individualInfo: `${year.slice(2)}-${month}-${day} ${hour}:${minute}:${second}.${fraction} ${Number(carNumber)}号(${Number(managementNumber)})`,
    };
}
