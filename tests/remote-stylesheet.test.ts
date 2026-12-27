import {once} from 'node:events'
import {createServer} from 'node:http'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {fetchAsText as fetchPreview} from '../client/src/utils/fetch'
import {Logger} from '../server/src/core/logger'
import {CSSServiceMap} from '../server/src/languages/services/css-service-map'
import {fetchAsText} from '../server/src/utils/fetch'


describe('remote stylesheet lifetime', () => {
	let server: ReturnType<typeof createServer>
	let url: string

	beforeEach(async () => {
		server = createServer()
		server.listen(0, '127.0.0.1')
		await once(server, 'listening')
		let address = server.address()
		if (!address || typeof address === 'string') {
			throw new Error('Missing local HTTP test port')
		}
		url = `http://127.0.0.1:${address.port}/theme.css`
	})

	afterEach(() => {
		server.close()
		server.closeAllConnections()
		vi.restoreAllMocks()
	})

	it('releases the workspace update after a truncated response and retries the stylesheet', async () => {
		let errors = vi.spyOn(Logger, 'error').mockImplementation(() => {})
		let css = new CSSServiceMap({all: () => []} as any, {} as any, {includeFileGlobPattern: '**/*.css'}, {} as any)
		server.once('request', (_request, response) => {
			response.writeHead(200, {'Content-Length': 100, Connection: 'close'})
			response.end('.incomplete {}')
		})

		try {
			css.trackMoreURI(url)
			await css.beFresh()
			expect(errors).toHaveBeenCalledOnce()
			expect(css.trackingMap.isFresh(url)).toBe(false)

			server.once('request', (_request, response) => response.end('.complete {}'))
			await css.beFresh()
			expect((await css.getFreshly(url))?.document.getText()).toBe('.complete {}')
		}
		finally {
			css.dispose()
		}
	})

	it('times out even when a server starts a response but never ends it', async () => {
		server.once('request', (_request, response) => response.write('.partial'))
		await expect(fetchAsText(url, 200)).rejects.toThrow()
	})

	it('cancels a preview in progress and releases the editor listener', async () => {
		let cancel!: () => void
		let dispose = vi.fn()
		let token = {
			isCancellationRequested: false,
			onCancellationRequested(callback: () => void) {
				cancel = callback
				return {dispose}
			},
		}
		let requested = once(server, 'request')
		let preview = fetchPreview(url, token)
		let [, response] = await requested
		response.write('.partial')
		cancel()

		await expect(preview).rejects.toThrow()
		expect(dispose).toHaveBeenCalledOnce()
	})
})
