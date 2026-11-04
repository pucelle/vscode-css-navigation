/** Expected when a Git checkout or atomic save removes a file during an asynchronous read. */
export function isMissingFileError(error: unknown): boolean {
	return typeof error === 'object' && error !== null && 'code' in error
		&& (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}
