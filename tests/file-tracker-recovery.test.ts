import * as fs from 'fs-extra'
import {FSWatcher, watch} from 'node:fs'
import {EventEmitter} from 'node:events'
import {afterEach, describe, expect, it, vi} from 'vitest'
import {FileChangeType} from '../server/node_modules/vscode-languageserver'
import {TextDocument} from '../server/node_modules/vscode-languageserver-textdocument'
import {FileTracker} from '../server/src/core/file-tracker/file-tracker'
import {walkDirectoryToMatchFiles} from '../server/src/core/file-tracker/file-walker'
import {TrackingReasonMask} from '../server/src/core/file-tracker/tracking-map'
import {Logger} from '../server/src/core/logger'


vi.mock('fs-extra', async importOriginal => {
	let actual = await importOriginal<typeof import('fs-extra')>()
	return {...actual, stat: vi.fn(actual.stat), lstat: vi.fn(actual.lstat), readdir: vi.fn(actual.readdir)}
})

vi.mock('node:fs', async importOriginal => {
	let actual = await importOriginal<typeof import('node:fs')>()
	return {...actual, watch: vi.fn(actual.watch)}
})


/** Expose controlled parse/load failures while retaining the real tracker update logic. */
class RecoverableTracker extends FileTracker {

	/** Timer/log identifier for this test tracker. */
	protected identifier = 'recovery-test'

	/** Observable parse behavior. */
	parse = vi.fn(async (_document: TextDocument) => {})

	/** Optional delayed disk read. */
	load = vi.fn(async (_uri: string): Promise<TextDocument | null> => null)

	constructor(watchTargetedFiles = false) {
		super({all: () => []} as any, {} as any, {
			includeFileGlobPattern: '**/*.scss',
			excludeGlobPattern: '**/node_modules/**',
			watchTargetedFiles,
		})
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
	vi.mocked(watch).mockReset()
	vi.mocked(fs.stat).mockReset()
})


describe('file tracker refresh for node_modules', () => {
	it('indexes an excluded stylesheet while it is open and refreshes edits to the same document object', async () => {
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		let document = TextDocument.create(uri, 'scss', 1, '.original {}')
		tracker.onDocumentOpenOrContentChanged(document)
		await tracker.beFresh()

		TextDocument.update(document, [{text: '.unsaved {}'}], 2)
		tracker.onDocumentOpenOrContentChanged(document)
		await tracker.beFresh()

		expect(tracker.parse.mock.calls.map(([parsed]) => parsed.getText())).toEqual(['.original {}', '.unsaved {}'])
		expect(tracker.load).not.toHaveBeenCalled()
		tracker.onDocumentClosed(document)
		expect(tracker.trackingMap.has(uri)).toBe(false)
	})

	it('uses the editor version for an imported stylesheet and restores disk content on close', async () => {
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		let diskDocument = TextDocument.create(uri, 'scss', 1, '.persisted {}')
		let editorDocument = TextDocument.create(uri, 'scss', 1, '.unsaved {}')
		tracker.load.mockResolvedValue(diskDocument)
		tracker.trackMoreURI(uri, TrackingReasonMask.ForceImported)
		await tracker.beFresh()

		tracker.onDocumentOpenOrContentChanged(editorDocument)
		await tracker.beFresh()
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Changed}]})
		await tracker.beFresh()
		tracker.onDocumentClosed(editorDocument)
		await tracker.beFresh()

		expect(tracker.parse.mock.calls.map(([parsed]) => parsed.getText())).toEqual([
			'.persisted {}', '.unsaved {}', '.persisted {}',
		])
		expect(tracker.trackingMap.getReason(uri)).toBe(TrackingReasonMask.ForceImported)
	})

	it('reloads a tracked dependency on a disk change without adding an inclusion reason', async () => {
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		tracker.load.mockResolvedValueOnce(TextDocument.create(uri, 'scss', 1, '.old {}'))
		tracker.load.mockResolvedValueOnce(TextDocument.create(uri, 'scss', 1, '.updated {}'))
		tracker.trackMoreURI(uri, TrackingReasonMask.ForceImported)
		await tracker.beFresh()

		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Changed}]})
		await tracker.beFresh()

		expect(tracker.parse.mock.calls.map(([parsed]) => parsed.getText())).toEqual(['.old {}', '.updated {}'])
		expect(tracker.trackingMap.getReason(uri)).toBe(TrackingReasonMask.ForceImported)
	})

	it('discards a disk read started before a newer dependency change', async () => {
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		let finishRead!: (document: TextDocument) => void
		tracker.load.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
		tracker.load.mockResolvedValueOnce(TextDocument.create(uri, 'scss', 1, '.updated {}'))
		tracker.trackMoreURI(uri, TrackingReasonMask.ForceImported)
		let updating = tracker.beFresh()

		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Changed}]})
		finishRead(TextDocument.create(uri, 'scss', 1, '.stale {}'))
		await updating
		await tracker.beFresh()

		expect(tracker.parse.mock.calls.map(([parsed]) => parsed.getText())).toEqual(['.updated {}'])
	})
})


describe('targeted file watches', () => {
	it('closes a shared directory watcher once and ignores tracking after disposal', () => {
		let watcher = mockDirectoryWatch()
		let tracker = new RecoverableTracker(true)
		let directory = 'file:///workspace/node_modules/package/'
		tracker.trackMoreURI(directory + 'first.scss')
		tracker.trackMoreURI(directory + 'second.scss')
		expect(watch).toHaveBeenCalledOnce()

		tracker.dispose()
		tracker.dispose()
		tracker.trackMoreURI(directory + 'late.scss')
		expect(watcher.close).toHaveBeenCalledOnce()
		expect(watch).toHaveBeenCalledOnce()
		expect(tracker.trackingMap.size()).toBe(0)
	})

	it('checks closed dependencies on lookup and renews their watchers after a missed removal and replacement', async () => {
		let watcher = mockDirectoryWatch()
		let tracker = new RecoverableTracker(true)
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		let stat = vi.mocked(fs.stat)
		stat.mockResolvedValue(mockFileStat(1, 1))
		tracker.load.mockResolvedValue(TextDocument.create(uri, 'scss', 1, '.initial {}'))
		tracker.trackMoreURI(uri, TrackingReasonMask.ForceImported)
		await tracker.beFresh()

		stat.mockResolvedValue(mockFileStat(1, 2))
		tracker.load.mockResolvedValue(TextDocument.create(uri, 'scss', 1, '.edited {}'))
		await tracker.uriBeFresh(uri)
		expect(watch).toHaveBeenCalledTimes(1)

		stat.mockRejectedValue(Object.assign(new Error('reinstall removed the file'), {code: 'ENOENT'}))
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Deleted}]})
		await tracker.beFresh()
		expect(tracker.trackingMap.getReason(uri)).toBe(TrackingReasonMask.ForceImported)

		stat.mockResolvedValue(mockFileStat(2, 3))
		tracker.load.mockResolvedValue(TextDocument.create(uri, 'scss', 1, '.reinstalled {}'))
		await tracker.beFresh()
		expect(tracker.parse.mock.calls.map(([parsed]) => parsed.getText())).toEqual([
			'.initial {}', '.edited {}', '.reinstalled {}',
		])
		expect(watch).toHaveBeenCalledTimes(2)
		expect(watcher.close).toHaveBeenCalledTimes(1)
	})

	it('adds and removes a targeted watch when configured exclusions change for a tracked workspace file', async () => {
		let watcher = mockDirectoryWatch()
		let tracker = new RecoverableTracker(true)
		let uri = 'file:///workspace/generated/layout.scss'
		vi.mocked(fs.stat).mockResolvedValue(mockFileStat(1, 1))
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Changed}]})
		expect(tracker.trackingMap.getReason(uri)).toBe(TrackingReasonMask.Included)
		expect(watch).not.toHaveBeenCalled()

		tracker.updateWatcherExcludePatterns(['**/generated/**'])
		expect(watch).toHaveBeenCalledTimes(1)
		tracker.updateWatcherExcludePatterns([])
		expect(watcher.close).toHaveBeenCalledTimes(1)
	})

	it('shares a directory watch, invalidates only the changed file, and disposes it when unused', async () => {
		let watcher = mockDirectoryWatch()
		let tracker = new RecoverableTracker(true)
		let uri = 'file:///workspace/node_modules/package/layout.scss'
		let neighbor = 'file:///workspace/node_modules/package/buttons.scss'
		vi.mocked(fs.stat).mockResolvedValue(mockFileStat(1, 1))
		tracker.load.mockImplementation(async file => TextDocument.create(file, 'scss', 1, '.tracked {}'))
		tracker.trackMoreURI(uri)
		tracker.trackMoreURI(neighbor)
		await tracker.beFresh()

		watcher.emit('change', 'change', 'layout.scss')
		expect(tracker.trackingMap.isFresh(uri)).toBe(false)
		expect(tracker.trackingMap.isFresh(neighbor)).toBe(true)
		expect(watch).toHaveBeenCalledTimes(1)

		tracker.remove(uri)
		expect(watcher.close).not.toHaveBeenCalled()
		tracker.remove(neighbor)
		expect(watcher.close).toHaveBeenCalledTimes(1)
	})
})


/** Mock the server's native directory watch while preserving dispatch and disposal. */
function mockDirectoryWatch() {
	let watcher = Object.assign(new EventEmitter(), {close: vi.fn()})
	vi.mocked(watch).mockImplementation((_directory, _options, listener) => {
		if (listener) {
			watcher.on('change', listener)
		}
		return watcher as unknown as FSWatcher
	})
	return watcher
}


/** Provide the filesystem metadata used to detect missed watcher events. */
function mockFileStat(inode: number, time: number) {
	return {
		isFile: () => true,
		isDirectory: () => false,
		dev: 1,
		ino: inode,
		size: 10,
		mtimeMs: time,
		ctimeMs: time,
	} as fs.Stats
}


describe('file tracker recovery during Git updates', () => {
	it.each([FileChangeType.Created, FileChangeType.Changed])('ignores a late stat after deletion for event %i', async type => {
		let tracker = new RecoverableTracker()
		let uri = 'file:///workspace/new.scss'
		let finish!: (stat: fs.Stats) => void
		vi.mocked(fs.stat).mockImplementationOnce(() => new Promise(resolve => {
			finish = resolve
		}))

		let pending = tracker.onWatchedFileOrFolderChanged({changes: [{uri, type}]})
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Deleted}]})
		finish(mockFileStat(1, 1))
		await pending
		expect(tracker.trackingMap.has(uri)).toBe(false)

		vi.mocked(fs.stat).mockResolvedValueOnce(mockFileStat(2, 2))
		await tracker.onWatchedFileOrFolderChanged({changes: [{uri, type: FileChangeType.Created}]})
		expect(tracker.trackingMap.has(uri)).toBe(true)
		tracker.dispose()
	})

	it('skips deleted children of an ongoing directory scan without losing siblings', async () => {
		let tracker = new RecoverableTracker()
		let folder = 'file:///workspace/styles'
		let deleted = folder + '/deleted.scss'
		vi.mocked(fs.stat).mockResolvedValueOnce({isDirectory: () => true} as fs.Stats)
		vi.mocked(fs.readdir).mockResolvedValueOnce(['deleted.scss', 'keep.scss'] as any)
		vi.mocked(fs.lstat).mockResolvedValue(mockFileStat(1, 1))
		await tracker.onWatchedFileOrFolderChanged({changes: [
			{uri: folder, type: FileChangeType.Created},
			{uri: deleted, type: FileChangeType.Deleted},
		]})

		expect(tracker.trackingMap.getURIs()).toEqual([folder + '/keep.scss'])
		tracker.dispose()
	})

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
