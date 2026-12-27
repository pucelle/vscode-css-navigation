import type {CancellationToken} from 'vscode'


/** Bound the lifetime of a remote document requested by the editor. */
const DOWNLOAD_TIMEOUT_MS = 15_000


/** Stop reading a remote preview if the editor cancels it or the download stalls. */
export async function fetchAsText(uri: string, token: CancellationToken): Promise<string> {
	let controller = new AbortController()
	let subscription = token.onCancellationRequested(() => controller.abort())
	let timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)

	try {
		let response = await fetch(uri, {signal: controller.signal, redirect: 'manual'})
		return await response.text()
	}
	finally {
		clearTimeout(timer)
		subscription.dispose()
	}
}
