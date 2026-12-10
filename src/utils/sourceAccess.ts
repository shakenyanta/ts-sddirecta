interface AccessOptions {
	resolve: (paths: string[], timeoutMs: number) => Promise<string>;
	isActive: () => boolean;
	onRetry: () => void;
	now?: () => number;
	pause?: (milliseconds: number) => Promise<void>;
}

// The deadline covers both attempts and the pause; timed-out workers are never retried.
export async function resolveSourceAccess(paths: string[], options: AccessOptions): Promise<string> {
	const now = options.now ?? (() => performance.now());
	const pause = options.pause ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
	const deadline = now() + 3000;
	for (let attempt = 0; attempt < 2; attempt++) {
		if (!options.isActive()) throw new Error('読込対象が変更されたためアクセス確認を中止しました');
		const remaining = Math.floor(deadline - now());
		if (remaining <= 0) throw new Error('アクセス確認の待ち時間が3秒に達しました');
		try {
			return await options.resolve(paths, Math.min(2000, remaining));
		} catch (reason) {
			const failure = reason && typeof reason === 'object' && 'message' in reason ? reason : null;
			if (attempt === 1 || !failure || !('retryable' in failure) || failure.retryable !== true
				|| !options.isActive() || deadline - now() <= 200) {
				throw new Error(failure && typeof failure.message === 'string' ? failure.message : String(reason));
			}
			options.onRetry();
			await pause(200);
		}
	}
	throw new Error('アクセス確認に失敗しました');
}
