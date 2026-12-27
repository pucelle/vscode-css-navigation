/** Bound the whole download, including a stalled response body. */
const DOWNLOAD_TIMEOUT_MS = 15_000


/** Reject incomplete responses so pending stylesheet updates can finish and retry. */
export async function fetchAsText(url: string, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<string> {
	let response = await fetch(url, {signal: AbortSignal.timeout(timeoutMs), redirect: 'manual'})
	return response.text()
}
