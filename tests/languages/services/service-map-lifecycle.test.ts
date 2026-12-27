import {mkdtemp, rm, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {TextDocument} from '../../../server/node_modules/vscode-languageserver-textdocument'
import {URI} from '../../../server/node_modules/vscode-uri'
import {getCodeLens} from '../../../server/src/code-lens'
import {getDiagnostics} from '../../../server/src/diagnostic'
import {TrackingReasonMask} from '../../../server/src/core/file-tracker/tracking-map'
import {Logger} from '../../../server/src/core/logger'
import {PathResolver} from '../../../server/src/languages/resolver/path'
import {CSSServiceMap, HTMLServiceMap} from '../../../server/src/languages/services'


const IMPORT_URI = 'file:///workspace/node_modules/package/theme.css'
const MINUTE = 60_000


/** Use real service maps with controlled cleanup times and no workspace scan. */
function createMaps() {
	let documents = {all: () => [], get: vi.fn()} as any
	let options = {includeFileGlobPattern: '**/*', watchTargetedFiles: true}
	let config = {enableGlobalEmbeddedCSS: true} as any
	let css = new CSSServiceMap(documents, {} as any, options, config)
	let html = new HTMLServiceMap(documents, {} as any, {...options, releaseTimeoutMs: 30 * MINUTE}, config)
	html.bindCSSServiceMap(css)
	return {html, css}
}


describe('service map lifetime', () => {
	let maps: ReturnType<typeof createMaps>

	beforeEach(() => {
		vi.useFakeTimers()
		vi.spyOn(Logger, 'getTimestamp').mockImplementation(() => Date.now())
		vi.spyOn(Logger, 'log').mockImplementation(() => {})
		maps = createMaps()
	})

	afterEach(() => {
		maps.html.dispose()
		maps.css.dispose()
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it.each([getDiagnostics, getCodeLens])('does not reopen a file closed during %s', async query => {
		let {html, css} = maps
		let document = TextDocument.create('file:///workspace/page.html', 'html', 1, '<div class="item"></div>')
		let config = {
			activeHTMLFileExtensions: ['html'],
			activeCSSFileExtensions: ['css'],
			enableGlobalEmbeddedCSS: true,
			enableClassNameDefinitionDiagnostic: true,
			enableClassNameReferenceDiagnostic: true,
			enableDefinitionCodeLens: true,
			enableReferenceCodeLens: true,
		} as any

		html.trackOpenedDocument(document)
		vi.spyOn(css, 'beFresh').mockImplementationOnce(async () => {
			html.onDocumentClosed(document)
		})
		await query(document, html, css, config)

		expect(css.beFresh).toHaveBeenCalledOnce()
		expect(html.trackingMap.has(document.uri)).toBe(false)
	})

	it('uses the live editor after idle cleanup and rejects outdated snapshots', async () => {
		let {html} = maps
		let uri = 'file:///workspace/page.html'
		let current = TextDocument.create(uri, 'html', 2, '<div class="current"></div>')
		vi.mocked(html.documents.get).mockReturnValue(current)
		expect(await html.forceGetServiceByDocument(TextDocument.create(uri, 'html', 1, ''))).toBeUndefined()
		expect(html.trackingMap.has(uri)).toBe(false)

		await html.forceGetServiceByDocument(TextDocument.create(uri, 'html', 2, current.getText()))
		expect(html.trackingMap.getDocument(uri)).toBe(current)
	})

	it.each(['html', 'css'] as const)('releases duplicate %s imports removed one at a time', async language => {
		let map = maps[language]
		let uri = 'file:///workspace/source.' + language
		let statement = language === 'html'
			? `<link rel="stylesheet" href="${IMPORT_URI}">`
			: `@import "${IMPORT_URI}";\n`
		let reason = language === 'html' ? TrackingReasonMask.ForceImported : TrackingReasonMask.Imported

		for (let count of [2, 1, 0]) {
			map.trackOpenedDocument(TextDocument.create(uri, language, 3 - count, statement.repeat(count)))
			await map.getFreshly(uri)
			expect(maps.css.trackingMap.getReason(IMPORT_URI)).toBe(count ? reason : 0)
		}

		vi.advanceTimersByTime(10 * MINUTE)
		expect(maps.css.trackingMap.has(IMPORT_URI)).toBe(false)
	})

	it('drops missing HTML imports and picks up replacements through the same watch', async () => {
		let {html, css} = maps
		let folder = await mkdtemp(join(tmpdir(), 'css-navigation-'))
		let file = join(folder, 'page.html')
		let uri = URI.file(file).toString()
		let stylesheet = join(folder, 'theme.css')
		let dependency = URI.file(stylesheet).toString()
		let markup = `<link rel="stylesheet" href="${dependency}">`
		try {
			await writeFile(stylesheet, '.theme {}')
			await writeFile(file, markup)
			html.trackMoreURI(uri, TrackingReasonMask.Included)
			await html.beFresh()
			await css.beFresh()
			expect(css.trackingMap.getReason(dependency)).toBe(TrackingReasonMask.ForceImported)
			expect(css.hasDefinedClassName('theme')).toBe(true)

			await unlink(file)
			await html.beFresh()
			await css.beFresh()
			expect(html.trackingMap.has(uri)).toBe(true)
			expect(css.trackingMap.getReason(dependency)).toBe(0)
			expect(css.hasDefinedClassName('theme')).toBe(false)

			await writeFile(file, markup)
			await html.beFresh()
			await css.beFresh()
			expect(css.trackingMap.getReason(dependency)).toBe(TrackingReasonMask.ForceImported)
			expect(css.hasDefinedClassName('theme')).toBe(true)
		}
		finally {
			html.dispose()
			css.dispose()
			await rm(folder, {recursive: true, force: true})
		}
	})

	it('releases successive HTML imports and class indexes on idle cleanup', async () => {
		let {html, css} = maps
		for (let i = 0; i < 3; i++) {
			let uri = IMPORT_URI.replace('theme', 'theme-' + i)
			let text = `<link rel="stylesheet" href="${uri}"><style>.local {}</style><div class="item"></div>`
			let document = TextDocument.create('file:///workspace/page.html', 'html', i, text)
			html.trackOpenedDocument(document)
			await html.beFresh()

			expect(css.trackingMap.getReason(uri)).toBe(TrackingReasonMask.ForceImported)
			expect(html.hasDefinedClassName('local')).toBe(true)
			expect(html.hasReferencedClassName('item')).toBe(true)

			vi.advanceTimersByTime(35 * MINUTE)
			expect(html.trackingMap.size()).toBe(0)
			expect(css.trackingMap.size()).toBe(0)
			expect(html.hasDefinedClassName('local')).toBe(false)
			expect(html.hasReferencedClassName('item')).toBe(false)
		}
	})

	it('keeps shared imports until the last owner releases them and preserves workspace files', async () => {
		let {html, css} = maps
		css.trackMoreURI(IMPORT_URI, TrackingReasonMask.Included)
		let text = `<link rel="stylesheet" href="${IMPORT_URI}">`
		let first = TextDocument.create('file:///workspace/a.html', 'html', 1, text)
		let second = TextDocument.create('file:///workspace/b.html', 'html', 1, text)
		html.trackOpenedDocument(first)
		html.trackOpenedDocument(second)
		await html.beFresh()
		html.onDocumentClosed(first)
		expect(css.trackingMap.getReason(IMPORT_URI)).toBe(TrackingReasonMask.Included | TrackingReasonMask.ForceImported)

		vi.advanceTimersByTime(35 * MINUTE)
		expect(css.trackingMap.getReason(IMPORT_URI)).toBe(TrackingReasonMask.Included)
	})

	it.each(['html', 'css'] as const)('discards imports resolved after closing a %s document', async language => {
		let map = maps[language]
		let text = language === 'html' ? '<link rel="stylesheet" href="./theme.css">' : '@import "./theme.css";'
		let document = TextDocument.create('file:///workspace/source.' + language, language, 1, text)
		let finish!: (uri: string) => void
		let pending = new Promise<string>(resolve => {
			finish = resolve
		})
		let resolveImport = vi.spyOn(PathResolver, 'resolveImportURI').mockReturnValueOnce(pending)
		map.trackOpenedDocument(document)
		let loading = map.getFreshly(document.uri)
		await Promise.resolve()
		expect(resolveImport).toHaveBeenCalledOnce()

		map.onDocumentClosed(document)
		finish(IMPORT_URI)
		await loading
		expect(maps.css.trackingMap.size()).toBe(0)
	})

	it('ignores stale imports when the same URI reopens at the same version', async () => {
		let {html, css} = maps
		let uri = 'file:///workspace/page.html'
		let old = TextDocument.create(uri, 'html', 1, `<link rel="stylesheet" href="${IMPORT_URI}">`)
		let current = TextDocument.create(uri, 'html', 1, '<div class="current"></div>')
		html.trackOpenedDocument(old)
		let loading = html.getFreshly(uri)
		html.onDocumentClosed(old)
		html.trackOpenedDocument(current)
		await loading

		expect(css.trackingMap.size()).toBe(0)
		await html.beFresh()
		expect(html.hasReferencedClassName('current')).toBe(true)
	})

	it('clears both cleanup timers and the CSS index even after the last file closes', async () => {
		let {css, html} = maps
		let document = TextDocument.create('file:///workspace/main.css', 'css', 1, '.test {}')
		css.trackOpenedDocument(document)
		await css.beFresh()
		await html.beFresh()
		expect(css.hasDefinedClassName('test')).toBe(true)
		css.onDocumentClosed(document)
		html.dispose()
		css.dispose()
		expect(css.hasDefinedClassName('test')).toBe(false)
		expect(vi.getTimerCount()).toBe(0)
	})
})
