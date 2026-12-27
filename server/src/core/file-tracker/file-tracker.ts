import * as path from 'path'
import * as fs from 'fs-extra'
import {DidChangeWatchedFilesParams, FileChangeType, TextDocuments, RemoteWindow} from 'vscode-languageserver'
import {TextDocument} from 'vscode-languageserver-textdocument'
import {Logger} from '../logger'
import {URI} from 'vscode-uri'
import {walkDirectoryToMatchFiles} from './file-walker'
import {TrackingMap, TrackingReasonMask} from './tracking-map'
import {TrackingTest} from './tracking-test'
import {fetchAsText} from '../../utils'
import {GlobPathSharer} from './glob-path-sharer'
import {isMissingFileError} from './file-error'
import {TargetedFileWatches} from './targeted-file-watches'


/** Specifies whether ignoring files by things specified in these files. */
export type Ignore = '.gitignore' | '.npmignore'

export interface FileTrackerOptions {

	/** Glob pattern of paths of included files. */
	includeFileGlobPattern: string

	/** Glob pattern of paths of  excluded files. */
	excludeGlobPattern?: string

	/** Glob pattern that files matched will always be included even they match `excludeGlobPatterns` or listed in `.gitignore` or `.npmignore`. */
	alwaysIncludeGlobSharer?: GlobPathSharer

	/** Ignore files by `.gitignore` or `.npmignore`. */
	ignoreFilesBy?: Ignore[]

	/** Start directory to track files. */
	startPath?: string

	/** The max count of files to track, default value is `Infinity`. */
	maxFileCount?: number

	/** If not use service after some milliseconds, release all resources. */
	releaseTimeoutMs?: number

	/** Client excludes which may suppress events from the recursive workspace watcher. */
	watcherExcludePatterns?: readonly string[]

	/** Watch targeted files directly on the server filesystem. */
	watchTargetedFiles?: boolean
}

/** Paths deleted while a file stat or directory walk is still pending. */
interface PendingScan {
	root: string
	deleted: string[]
}


/** Clean long-unused imported only or no reason sources every 5 mins. */
const CHECK_UNUSED_TIME_INTERVAL = 5 * 60 * 1000


/** Class to track one type of files in a directory. */
export abstract class FileTracker {

	readonly documents: TextDocuments<TextDocument>
	readonly window: RemoteWindow
	readonly startPath: string | null
	readonly alwaysIncludeGlobSharer: GlobPathSharer | null
	readonly ignoreFilesBy: Ignore[]
	readonly maxFileCount: number
	readonly releaseTimeoutMs: number
	readonly trackingMap: TrackingMap = new TrackingMap()

	/** Files whose disk changes need a targeted watcher and metadata fallback. */
	private readonly targetedWatches: TargetedFileWatches | null

	/** Files reached through an import, direct lookup or always-include glob. */
	private readonly outsideScanURIs = new Set<string>()

	/** Deletion events invalidate only scans already in progress. */
	private readonly pendingScans = new Set<PendingScan>()

	protected abstract identifier: string
	protected test: TrackingTest
	protected startDataLoaded: boolean = true
	protected updating: Promise<void> | null = null
	protected releaseTimeout: NodeJS.Timeout | null = null

	/** A stopped tracker must not acquire resources from pending workspace scans. */
	private disposed = false

	/** Periodic cleanup of imports no longer used by a tracked file. */
	private readonly importCleanupInterval: NodeJS.Timeout

	/**
	 * update request may come from track, or beFresh, we cant make sure they will have no conflict
	 * so we need a promise to lock it to avoid two update task are executed simultaneously.
	 */
	protected updatePromiseMap: Map<string, Promise<void>> = new Map()

	constructor(documents: TextDocuments<TextDocument>, window: RemoteWindow, options: FileTrackerOptions) {
		this.documents = documents
		this.window = window
		this.startPath = options.startPath || null
		this.alwaysIncludeGlobSharer = options.alwaysIncludeGlobSharer || null
		this.ignoreFilesBy = options.ignoreFilesBy || []
		this.maxFileCount = options.maxFileCount ?? Infinity
		this.releaseTimeoutMs = options.releaseTimeoutMs ?? Infinity

		this.test = new TrackingTest(options)
		this.targetedWatches = options.watchTargetedFiles ? new TargetedFileWatches(uri => this.expireClosedFile(uri)) : null

		if (this.startPath) {
			this.startDataLoaded = false
		}

		// Clean long-unused imported only sources every 5mins.
		this.importCleanupInterval = setInterval(this.clearImportedOnlyResources.bind(this), CHECK_UNUSED_TIME_INTERVAL)
	}

	/** Stop background work and release cached files and directory watches. */
	dispose() {
		if (this.disposed) {
			return
		}

		this.disposed = true
		clearInterval(this.importCleanupInterval)
		if (this.releaseTimeout) {
			clearTimeout(this.releaseTimeout)
			this.releaseTimeout = null
		}

		this.releaseResources()
	}

	/** When document opened or content changed from vscode editor. */
	onDocumentOpenOrContentChanged(document: TextDocument) {

		if (this.trackingMap.has(document.uri) || this.test.shouldTrackOpenedURI(document.uri)) {
			this.trackOpenedDocument(document)
		}
	}

	/** After document saved. */
	onDocumentSaved(document: TextDocument) {
		let fresh = this.trackingMap.isFresh(document.uri)

		// Since `onDidChangeWatchedFiles` event was triggered so frequently, we only do updating after saved.
		if (!fresh && this.updating) {
			void this.updateURI(document.uri).catch(Logger.error)
		}
	}

	/** After document closed. */
	onDocumentClosed(document: TextDocument) {
		if (this.trackingMap.has(document.uri)) {
			this.afterFileClosed(document.uri)
		}
	}

	/** After changes of files or folders. */
	async onWatchedFileOrFolderChanged(params: DidChangeWatchedFilesParams) {
		let scans: Promise<void>[] = []
		for (let change of params.changes) {
			let uri = change.uri
			let fsPath = URI.parse(uri).fsPath
			if (/[\\/]\.git(?:[\\/]|$)/.test(fsPath)) {
				continue
			}

			if (change.type === FileChangeType.Deleted) {
				this.afterDirDeleted(uri)
			}
			else if (this.trackingMap.has(uri)) {
				this.expireClosedFile(uri)
			}
			else if (change.type === FileChangeType.Created && this.startDataLoaded) {
				scans.push(this.tryTrackFileOrFolder(fsPath))
			}
			else if (change.type === FileChangeType.Changed && this.test.shouldIncludePath(fsPath)) {
				scans.push(this.tryTrackFileOrFolder(fsPath, false))
			}
		}

		await Promise.all(scans)
	}


	/** Track file or folder. */
	private async tryTrackFileOrFolder(fsPath: string, includeFolders = true) {
		if (this.disposed || this.test.shouldExcludePath(fsPath)) {
			return
		}

		let scan: PendingScan = {root: URI.file(fsPath).toString(), deleted: []}
		this.pendingScans.add(scan)
		try {
			let stat = await fs.stat(fsPath)
			if (!this.pendingScans.has(scan)) {
				return
			}

			if (includeFolders && stat.isDirectory()) {
				await this.tryTrackFolder(fsPath, scan)
			}
			else if (stat.isFile() && this.test.shouldIncludePath(fsPath)) {
				this.trackURI(scan.root, TrackingReasonMask.Included)
			}
		}
		catch (error) {
			if (!isMissingFileError(error)) {
				throw error
			}
		}
		finally {
			this.pendingScans.delete(scan)
		}
	}
	
	/** Track folder. */
	private async tryTrackFolder(folderPath: string, scan: PendingScan) {
		let filePathsGenerator = walkDirectoryToMatchFiles(folderPath, this.ignoreFilesBy, this.maxFileCount)
		let count = 0

		for await (let absPath of filePathsGenerator) {
			if (!this.pendingScans.has(scan)) {
				break
			}

			if (this.test.shouldTrackPath(absPath)) {
				let uri = URI.file(absPath).toString()
				if (scan.deleted.some(deleted => uri === deleted || uri.startsWith(deleted + '/'))) {
					continue
				}

				this.trackURI(uri, TrackingReasonMask.Included)
				count++

				if (count >= this.maxFileCount) {
					this.window.showWarningMessage(`CSS Navigation limits scanning at most "${this.maxFileCount}" files for performance reason, you may increase it by setting 'maxFileCount' option!`)
					break
				}
			}
		}
	}

	/** Track more uri, normally imported uri. */
	trackMoreURI(uri: string, reason: TrackingReasonMask | 0 = 0) {
		if (this.disposed) {
			return
		}

		let currentReason = this.trackingMap.getReason(uri) ?? 0
		if (this.targetedWatches && !(currentReason & TrackingReasonMask.Included)) {
			this.outsideScanURIs.add(uri)
			if (this.trackingMap.has(uri)) {
				this.updateTargetedWatch(uri)
			}
		}

		this.trackURI(uri, reason)
	}

	/** Track or re-track by uri, not validate whether should track here. */
	private trackURI(uri: string, reason: TrackingReasonMask | 0) {
		let hasTracked = this.trackingMap.has(uri)
		this.trackingMap.trackByReason(uri, reason)

		if (!hasTracked) {
			this.afterNewFileTracked(uri)
		}
	}

	/** Untrack a file by uri. */
	protected untrackURI(uri: string) {
		this.targetedWatches?.delete(uri)
		this.outsideScanURIs.delete(uri)
		this.trackingMap.delete(uri)
		this.afterFileUntracked(uri)
	}

	/** Track or re-track opened file from document, or update tracking, no matter files inside or outside workspace. */
	trackOpenedDocument(document: TextDocument) {
		if (this.disposed) {
			return
		}

		let uri = document.uri
		let hasTracked = this.trackingMap.has(uri)
		let freshBefore = this.trackingMap.isFresh(uri)

		this.trackingMap.trackByDocument(document)
		let freshAfter = this.trackingMap.isFresh(uri)
		let expired = freshBefore && !freshAfter

		if (expired) {
			this.afterFileExpired(uri)
		}
		else if (!hasTracked) {
			this.afterNewFileTracked(uri)
		}
	}


	/** After tracked a new file, will check if it's fresh. */
	private afterNewFileTracked(uri: string) {
		this.updateTargetedWatch(uri)
		this.onFileTracked(uri)

		if (this.updating) {
			void this.updateURI(uri).catch(Logger.error)
		}
	}

	/** After file or folder deleted from disk. */
	private afterDirDeleted(deletedURI: string) {
		let directoryPrefix = deletedURI.endsWith('/') ? deletedURI : deletedURI + '/'
		for (let scan of this.pendingScans) {
			if (scan.root === deletedURI || scan.root.startsWith(directoryPrefix)) {
				this.pendingScans.delete(scan)
			}
			else if (deletedURI.startsWith(scan.root + '/')) {
				scan.deleted.push(deletedURI)
			}
		}

		for (let uri of this.trackingMap.getURIs()) {
			if (uri === deletedURI || uri.startsWith(directoryPrefix)) {
				if (this.targetedWatches?.has(uri)) {
					this.expireClosedFile(uri)
				}
				else {
					this.untrackURI(uri)
				}
			}
		}
	}

	/** Disk notifications never replace the buffer of an open document. */
	private expireClosedFile(uri: string) {
		if (this.trackingMap.has(uri) && !this.trackingMap.getDocument(uri)) {
			this.expireURI(uri)
		}
	}

	/** Invalidate a tracked disk file or a dependency whose editor closed. */
	private expireURI(uri: string) {
		if (this.trackingMap.expire(uri)) {
			this.afterFileExpired(uri)
		}
	}

	/** After knows that file get expired. */
	private afterFileExpired(uri: string) {
		Logger.log(`✏️ ${decodeURIComponent(uri)} expired`)
		this.onFileExpired(uri)

		if (this.updating) {
			void this.updateURI(uri).catch(Logger.error)
		}
	}

	/** After file get closed, decide whether untrack it. */
	private afterFileClosed(uri: string) {
		if (!this.trackingMap.getDocument(uri)) {
			return
		}

		this.trackingMap.removeReason(uri, TrackingReasonMask.Opened)

		if (this.trackingMap.getReason(uri)) {
			this.expireURI(uri)
		}
		else {
			this.untrackURI(uri)
		}
	}

	/** After removed file from tracking. */
	private afterFileUntracked(uri: string) {
		Logger.log(`🗑️ ${decodeURIComponent(uri)} removed`)
		this.onFileUntracked(uri)
	}

	/** After file tracked. */
	protected onFileTracked(_uri: string) {}

	/** After file expired. */
	protected onFileExpired(_uri: string) {}

	/** After file untracked. */
	protected onFileUntracked(_uri: string) {}


	/** Reconcile watches when the user changes VS Code's file watcher exclusions. */
	updateWatcherExcludePatterns(patterns: readonly string[]) {
		this.test.setWatcherExcludePatterns(patterns)
		for (let uri of this.trackingMap.getURIs()) {
			this.updateTargetedWatch(uri)
		}
	}

	/** Watch files already tracked through a path the recursive watcher may miss. */
	private updateTargetedWatch(uri: string) {
		if (!this.targetedWatches) {
			return
		}

		let file = URI.parse(uri)
		if (file.scheme !== 'file' || /[\\/]\.git(?:[\\/]|$)/.test(file.fsPath)) {
			return
		}

		let targeted = this.outsideScanURIs.has(uri)
			|| this.test.matchesExcludePath(file.fsPath)
			|| this.test.matchesWatcherExcludePath(file.fsPath)
		if (targeted) {
			if (this.targetedWatches.add(uri)) {
				this.expireURI(uri)
			}
		}
		else {
			this.targetedWatches.delete(uri)
		}
	}

	/** Fall back to disk metadata when a targeted watcher misses an external edit. */
	private async checkTrackedDiskFile(uri: string) {
		if (!this.targetedWatches || !this.trackingMap.has(uri) || this.trackingMap.getDocument(uri)) {
			return
		}

		if (await this.targetedWatches.hasChanged(uri)) {
			this.expireClosedFile(uri)
		}
	}


	/** Ensure all the content be fresh. */
	async beFresh() {
		if (this.targetedWatches) {
			let uris = [...this.targetedWatches.keys()]
			if (uris.length > 0) {
				await Promise.all(uris.map(uri => this.checkTrackedDiskFile(uri)))
			}
		}

		if (this.disposed || this.trackingMap.allFresh) {
			return
		}

		if (this.updating) {
			await this.updating
		}
		else {
	
			this.updating = this.doUpdating()
			try {
				await this.updating
				let allFresh = this.trackingMap.getURIs().every(uri => this.trackingMap.isFresh(uri))
				this.trackingMap.setAllFresh(allFresh)
			}
			finally {
				this.updating = null
			}
		}

		this.resetReleaseTimeout()
	}

	/** 
	 * Ensure specified content be fresh, if it has been included.
	 * Normally use this only for imported sources.
	 */
	async uriBeFresh(uri: string) {
		if (this.targetedWatches?.has(uri)) {
			await this.checkTrackedDiskFile(uri)
		}

		if (!this.trackingMap.has(uri)) {
			return
		}

		if (!this.trackingMap.isFresh(uri)) {
			await this.updateURI(uri)
		}
	}

	/** Update all the contents that need to be updated. */
	private async doUpdating() {
		if (!this.startDataLoaded) {
			await this.loadStartData()
		}

		let timer = Logger.timeStart(this.identifier + '-update')
		let updatedFileCount = 0

		try {
			for (let uri of this.trackingMap.getURIs()) {
				if (!this.trackingMap.isFresh(uri)) {

					// Note here not wait it.
					void this.updateURI(uri).catch(Logger.error)
				}
			}

			let loopCount = 0

			// May track more files and push more promises when updating.
			while (this.updatePromiseMap.size > 0 && loopCount++ < 10) {
				let allPromises = [...this.updatePromiseMap.values()]

				await Promise.all(allPromises)

				updatedFileCount += allPromises.length
				await Promise.resolve()
			}

			this.onAfterUpdated()
		}
		finally {
			Logger.timeEnd(timer, updatedFileCount > 0 ? `${updatedFileCount} files loaded` : null)
		}
	}

	/** Do more after updated. */
	protected onAfterUpdated() {}

	/** Load all files inside `startPath` and `alwaysIncludeGlobPattern`, and also all opened documents. */
	private async loadStartData() {
		let timer = Logger.timeStart(this.identifier + '-track')
		
		try {
			for (let document of this.documents.all()) {
				this.onDocumentOpenOrContentChanged(document)
			}

			if (this.alwaysIncludeGlobSharer) {
				let alwaysIncludePaths = await this.alwaysIncludeGlobSharer.get()

				for (let filePath of alwaysIncludePaths) {

					// Normalize it.
					filePath = URI.file(filePath).fsPath

					if (this.test.shouldIncludePath(filePath)) {
						this.trackMoreURI(URI.file(filePath).toString(), TrackingReasonMask.Included)
					}
				}
			}

			await this.tryTrackFileOrFolder(this.startPath!)

			this.startDataLoaded = true
		}
		finally {
			Logger.timeEnd(timer, `${this.trackingMap.size()} files tracked`)
		}
	}

	/** Update one file, returns whether updated. */
	private async updateURI(uri: string): Promise<boolean> {
		let promise = this.updatePromiseMap.get(uri)
		if (promise) {
			await promise
		}
		else {
			promise = this.doingUpdateURI(uri)
			this.updatePromiseMap.set(uri, promise)

			try {
				await promise
			}
			finally {
				this.updatePromiseMap.delete(uri)
			}
		}

		return true
	}

	/** Doing update and returns a promise. */
	private async doingUpdateURI(uri: string) {
		let revision = this.trackingMap.getRevision(uri)
		if (!revision) {
			return
		}

		let document = this.trackingMap.getDocument(uri)
		if (!document) {
			let exists = this.targetedWatches?.has(uri) ? await this.targetedWatches.capture(uri) : true
			let loaded = exists ? await this.loadDocument(uri) : null
			let currentRevision = this.trackingMap.getRevision(uri)
			if (!currentRevision) {
				return
			}

			document = this.trackingMap.getDocument(uri)
			if (document) {
				revision = currentRevision
			}
			else if (revision === currentRevision) {
				document = loaded
				if (!exists) {
					// Keep the dependency and its watcher for recreation at the same path.
					this.onFileUntracked(uri)
					this.trackingMap.setImported([], uri)
					this.trackingMap.setFresh(uri, true)
				}
			}
		}

		if (document) {
			// LSP reuses the editor document object for later edits.
			let snapshot = TextDocument.create(document.uri, document.languageId, document.version, document.getText())
			await this.parseDocument(uri, snapshot, revision)

			if (this.trackingMap.getRevision(uri) === revision) {
				this.trackingMap.setFresh(uri, true)
			}

			Logger.log(`📃 ${decodeURIComponent(uri)} loaded`)
		}
	}

	/** Load text content and create one document. */
	protected async loadDocument(uri: string): Promise<TextDocument | null> {
		let languageId = path.extname(uri).slice(1).toLowerCase()
		let document: TextDocument | null = null
		let protocol = URI.parse(uri).scheme

		if (protocol === 'http' || protocol === 'https') {
			try {
				
				// Use private uri protocol to open remote files.
				let myURI = 'css-nav-uri:' + uri

				let text = await fetchAsText(uri)
				document = TextDocument.create(myURI, languageId, 1, text)
			}
			catch (err) {
				Logger.error(err)
			}
		}
		else if (protocol === 'file') {
			try {
				let text = (await fs.readFile(URI.parse(uri).fsPath)).toString('utf8')
				document = TextDocument.create(uri, languageId, 1, text)
			}
			catch (err) {
				if (!isMissingFileError(err)) {
					Logger.error(err)
				}
			}
		}

		return document
	}

	/** Parsed document by the way you need. */
	protected async parseDocument(_uri: string, _document: TextDocument, _revision: symbol) {}



	/** Reset release timeout if needed. */
	protected resetReleaseTimeout() {
		if (this.releaseTimeout) {
			clearTimeout(this.releaseTimeout)
		}

		if (!this.disposed && isFinite(this.releaseTimeoutMs)) {
			this.releaseTimeout = setTimeout(this.releaseResources.bind(this), this.releaseTimeoutMs)
		}
	}

	/** Release all resources. */
	protected releaseResources() {
		let size = this.trackingMap.size()
		this.startDataLoaded = !this.startPath
		this.pendingScans.clear()
		this.targetedWatches?.clear()
		this.outsideScanURIs.clear()
		this.trackingMap.clear()

		Logger.log(`⏰ All ${size} long-unused resources released`)
		this.onReleaseResources()
	}

	protected onReleaseResources() {}

	/** Clean imported only resource. */
	protected clearImportedOnlyResources() {
		let timestamp = Logger.getTimestamp() - CHECK_UNUSED_TIME_INTERVAL
		let uris = [...this.trackingMap.walkInActiveAndExpiredURIs(timestamp)]

		if (uris.length === 0) {
			return
		}

		for (let uri of uris) {
			this.untrackURI(uri)
		}

		Logger.log(`⏰ ${uris.length} long-unused imported only resources released`)
	}
}
