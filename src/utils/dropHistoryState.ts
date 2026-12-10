export interface DropHistoryEntry {
	id: string;
	droppedAt: number;
	paths: string[];
	favorite?: boolean;
}

export interface DropHistoryState {
	version: 1;
	entries: DropHistoryEntry[];
}

export const dropHistoryStorageKey = 'sddirecta-drop-history-v1';

export interface DropHistoryDiagnostics {
	status: 'missing' | 'valid' | 'invalid' | 'unavailable';
	version: number | null;
	entry_count: number | null;
	error: string | null;
}

// Only report schema metadata and validator-generated reasons, never stored values.
export function collectDropHistoryDiagnostics(
	read: () => string | null = () => localStorage.getItem(dropHistoryStorageKey),
): DropHistoryDiagnostics {
	const diagnostic: DropHistoryDiagnostics = { status: 'missing', version: null, entry_count: null, error: null };
	let raw;
	try {
		raw = read();
	} catch {
		return { ...diagnostic, status: 'unavailable', error: '履歴の保存領域を読み取れません' };
	}
	if (raw === null) return diagnostic;
	try {
		const state = JSON.parse(raw);
		if (Number.isSafeInteger(state?.version)) diagnostic.version = state.version;
		if (Array.isArray(state?.entries)) diagnostic.entry_count = state.entries.length;
	} catch {
		return { ...diagnostic, status: 'invalid', error: '履歴のJSON形式が不正です' };
	}
	try {
		parseDropHistoryState(raw);
		return { ...diagnostic, status: 'valid' };
	} catch (error) {
		return { ...diagnostic, status: 'invalid', error: (error as Error).message };
	}
}

// Validate the whole document so damaged history is never silently discarded.
export function parseDropHistoryState(raw: string): DropHistoryState {
	let state;
	try {
		state = JSON.parse(raw);
	} catch {
		throw new Error('履歴のJSON形式が不正です');
	}
	if (state?.version !== 1) throw new Error('履歴のversionが1ではありません');
	if (!Array.isArray(state.entries)) throw new Error('履歴のentriesが配列ではありません');
	const ids = new Set<string>();
	for (const [index, entry] of state.entries.entries()) {
		const invalid = (reason: string): never => {
			throw new Error(`履歴${index + 1}件目: ${reason}`);
		};
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid('レコードがオブジェクトではありません');
		if (typeof entry.id !== 'string'
			|| !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.id)) invalid('idがUUID形式ではありません');
		if (ids.has(entry.id)) invalid('idが前の履歴と重複しています');
		if (!Number.isSafeInteger(entry.droppedAt)) invalid('droppedAtが安全な整数ではありません');
		if (entry.droppedAt < 0 || entry.droppedAt > 8640000000000000) invalid('droppedAtが日時の有効範囲外です');
		if (entry.favorite !== undefined && typeof entry.favorite !== 'boolean') invalid('favoriteが真偽値ではありません');
		if (!Array.isArray(entry.paths)) invalid('pathsが配列ではありません');
		if (!entry.paths.length) invalid('pathsが空です');
		for (const [pathIndex, path] of entry.paths.entries()) {
			const field = `pathsの${pathIndex + 1}番目`;
			if (typeof path !== 'string') invalid(`${field}が文字列ではありません`);
			if (!path.length) invalid(`${field}が空です`);
			if (path.length > 32768) invalid(`${field}が32768文字を超えています`);
			if (path.includes('\0')) invalid(`${field}にNUL文字が含まれています`);
		}
		ids.add(entry.id);
	}
	return state;
}
