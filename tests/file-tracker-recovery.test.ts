import * as fs from 'fs-extra'
import {afterEach, describe, expect, it, vi} from 'vitest'
import {TextDocument} from '../server/node_modules/vscode-languageserver-textdocument'
import {FileTracker} from '../server/src/core/file-tracker/file-tracker'
import {walkDirectoryToMatchFiles} from '../server/src/core/file-tracker/file-walker'
import {Logger} from '../server/src/core/logger'


vi.mock('fs-extra', async importOriginal => {
	let actual = await importOriginal<typeof import('fs-extra')>()
	return {...actual, stat: vi.fn(actual.stat), lstat: vi.fn(actual.lstat), readdir: vi.fn(actual.readdir)}
})


/** Expose controlled parse/load failures while retaining the real tracker update logic. */
class RecoverableTracker extends FileTracker {

	/** Timer/log identifier for this test tracker. */
	protected identifier = 'recovery-test'

	/** Observable parse behavior. */
	parse = vi.fn(async (_document: TextDocument) => {})

	/** Optional delayed disk read. */
	load = vi.fn(async (_uri: string): Promise<TextDocument | null> => null)

	constructor() {
		super({all: () => []} as any, {} as any, {includeFileGlobPattern: '**/*.scss'})
	}

	/** Delegate parser work to the test's controlled callback. */
	protected override async parseDocument(_uri: string, document: TextDocument) {
		await this.parse(document)
	}

	/** Delegate disk loading to a deferred read. */
	protected override loadDocument(uri: string) {
		return this.load(uri)
	}

	/** Simulate deletion while disk loading is in flight. */
	remove(uri: string) {
		this.untrackURI(uri)
	}
}


afterEach(() => {
	vi.restoreAllMocks()
	vi.clearAllMocks()
})


describe('file tracker recovery during Git updates', () => {
	it('releases both update locks after a failed parse and retries on the next request', async () => {
		vi.spyOn(Logger, 'error').mockImplementation(() => {})
		let tracker = new RecoverableTracker()
		let document = TextDocument.create('file:///workspace/layout.scss', 'scss', 1, '.a {}')
		tracker.parse.mockRejectedValueOnce(new Error('parse failed'))
		tracker.trackOpenedDocument(document)
		await expect(tracker.beFresh()).rejects.toThrow('parse failed')
		await expect(tracker.beFresh()).resolves.toBeUndefined()

		expect(tracker.parse).toHaveBeenCalledTimes(2)
		expect(tracker.trackingMap.isFresh(document.uri)).toBe(true)
	})

	it('does not mark a newer edit fresh when an older parse completes', async () => {
		let finish!: () => void
		let tracker = new RecoverableTracker()
		let document = TextDocument.create('file:///workspace/layout.scss', 'scss', 1, '.old {}')
		tracker.parse.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
		tracker.trackOpenedDocument(document)
		let updating = tracker.beFresh()
		let next = TextDocument.create(document.uri, 'scss', 2, '.new {}')
		tracker.trackOpenedDocument(next)
		finish()
		await updating
		expect(tracker.trackingMap.isFresh(document.uri)).toBe(false)
		await tracker.beFresh()

		expect(tracker.parse).toHaveBeenLastCalledWith(next)
		expect(tracker.trackingMap.isFresh(document.uri)).toBe(true)
	})

	it('handles a tracked file being deleted while its disk read is pending', async () => {
		let finish!: (document: TextDocument) => void
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/layout.scss'
		tracker.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
		tracker.trackMoreURI(uri)
		let updating = tracker.beFresh()
		tracker.remove(uri)
		finish(TextDocument.create(uri, 'scss', 1, '.a {}'))
		await updating

		expect(tracker.parse).not.toHaveBeenCalled()
		expect(tracker.trackingMap.has(uri)).toBe(false)
	})

	it('ignores Git metadata notifications before performing filesystem I/O', async () => {
		let tracker = new RecoverableTracker()
		let stat = vi.mocked(fs.stat)
		await tracker.onWatchedFileOrFolderChanged({changes: [
			{uri: 'file:///workspace/.git/index.lock', type: 2},
			{uri: 'file:///workspace/.git/refs', type: 1},
			{uri: 'file:///workspace/.git/objects', type: 3},
		]})

		expect(stat).not.toHaveBeenCalled()
	})

	it('keeps an editor document opened while an older disk read was pending', async () => {
		let finish!: (document: TextDocument) => void
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/layout.scss'
		tracker.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
		tracker.trackMoreURI(uri)
		let updating = tracker.beFresh()
		let editorDocument = TextDocument.create(uri, 'scss', 3, '.new-editor-content {}')
		tracker.trackOpenedDocument(editorDocument)
		finish(TextDocument.create(uri, 'scss', 0, '.old-disk-content {}'))
		await updating

		expect(tracker.parse).toHaveBeenCalledWith(editorDocument)
		expect(tracker.trackingMap.getDocument(uri)).toBe(editorDocument)
	})

	it('treats files disappearing during stat as normal checkout activity', async () => {
		let tracker = new RecoverableTracker()
		let error = Object.assign(new Error('file gone'), {code: 'ENOENT'})
		vi.mocked(fs.stat).mockRejectedValueOnce(error)
		let report = vi.spyOn(Logger, 'error').mockImplementation(() => {})
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri: 'file:///workspace/layout.scss', type: 2}]})

		expect(report).not.toHaveBeenCalled()
	})

	it('handles a directory removed between readdir and stat', async () => {
		vi.mocked(fs.readdir).mockResolvedValueOnce(['gone.scss'] as any)
		vi.mocked(fs.lstat).mockRejectedValueOnce(Object.assign(new Error('file gone'), {code: 'ENOENT'}))
		let paths: string[] = []
		for await (let file of walkDirectoryToMatchFiles('D:/workspace', [])) {
			paths.push(file)
		}

		expect(paths).toEqual([])
	})
})
