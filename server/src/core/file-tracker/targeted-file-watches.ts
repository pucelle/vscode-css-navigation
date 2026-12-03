import * as fs from 'fs-extra'
import {FSWatcher, watch} from 'node:fs'
import * as path from 'node:path'
import {URI} from 'vscode-uri'
import {Logger} from '../logger'
import {isMissingFileError} from './file-error'


/** A non-recursive watch shared by the tracked files in one directory. */
interface WatchedDirectory {
	files: Set<string>
	watcher: FSWatcher | null
	reportedError: boolean
}


/** Identity and content metadata for a file at a tracked path. */
interface FileStamp {
	identity: string
	content: string
}


/** The parent directory and last observed disk state of a tracked file. */
interface WatchedFile {
	directoryPath: string
	fileName: string
	stamp?: FileStamp | null
}


/** Own targeted watchers and verify cached files when external events are missed. */
export class TargetedFileWatches {
	private readonly onChanged: (uri: string) => void
	private readonly files = new Map<string, WatchedFile>()
	private readonly directories = new Map<string, WatchedDirectory>()

	constructor(onChanged: (uri: string) => void) {
		this.onChanged = onChanged
	}

	/** Start watching a disk file when it first becomes eligible. */
	add(uri: string): boolean {
		if (this.files.has(uri)) {
			return false
		}

		let fsPath = URI.parse(uri).fsPath
		let directoryPath = path.dirname(fsPath)
		let fileName = this.matchFileName(path.basename(fsPath))
		let file: WatchedFile = {directoryPath, fileName}
		this.files.set(uri, file)

		let directory = this.directories.get(directoryPath)
		if (!directory) {
			directory = {files: new Set(), watcher: null, reportedError: false}
			this.directories.set(directoryPath, directory)
		}

		directory.files.add(uri)
		this.ensureWatch(directoryPath, directory)
		return true
	}

	/** Whether a path is kept across delete and create events. */
	has(uri: string): boolean {
		return this.files.has(uri)
	}

	/** Iterate only targeted paths for the lookup-time metadata check. */
	keys(): IterableIterator<string> {
		return this.files.keys()
	}

	/** Release the directory watcher once its last tracked file is removed. */
	delete(uri: string) {
		let file = this.files.get(uri)
		if (!file) {
			return
		}

		this.files.delete(uri)
		let directory = this.directories.get(file.directoryPath)!
		directory.files.delete(uri)
		if (directory.files.size === 0) {
			this.closeWatch(directory)
			this.directories.delete(file.directoryPath)
		}
	}

	/** Release all registrations owned by this tracker. */
	clear() {
		for (let uri of this.keys()) {
			this.delete(uri)
		}
	}

	/** Record the disk state before reading so a concurrent write remains detectable. */
	async capture(uri: string): Promise<boolean> {
		let file = this.files.get(uri)
		if (!file) {
			return true
		}

		let stamp = await this.check(uri, file)
		return stamp !== null
	}

	/** Detect a missed edit or replacement since the last observed state. */
	async hasChanged(uri: string): Promise<boolean> {
		let file = this.files.get(uri)
		if (!file || file.stamp === undefined) {
			return false
		}

		let previous = file.stamp
		let stamp = await this.check(uri, file)
		return stamp !== undefined && previous?.content !== stamp?.content
	}

	/** Update metadata and renew the watch after a file disappears or is replaced. */
	private async check(uri: string, file: WatchedFile): Promise<FileStamp | null | undefined> {
		let previous = file.stamp
		let stamp = await this.readStamp(uri)
		if (stamp === undefined || this.files.get(uri) !== file || file.stamp !== previous) {
			return undefined
		}

		if (previous === undefined || previous?.content !== stamp?.content) {
			file.stamp = stamp
		}
		if (stamp) {
			let directory = this.directories.get(file.directoryPath)!
			if (previous !== undefined && previous?.identity !== stamp.identity) {
				this.closeWatch(directory)
			}
			this.ensureWatch(file.directoryPath, directory)
		}

		return stamp
	}

	/** Read only metadata. A missing path is a valid state during package reinstalls. */
	private async readStamp(uri: string): Promise<FileStamp | null | undefined> {
		try {
			let stat = await fs.stat(URI.parse(uri).fsPath)
			if (!stat.isFile()) {
				return null
			}

			let identity = `${stat.dev}:${stat.ino}`
			return {identity, content: `${identity}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`}
		}
		catch (error) {
			if (isMissingFileError(error)) {
				return null
			}

			Logger.error(error)
			return undefined
		}
	}

	/** Use the server filesystem to watch changes independently of VS Code's excludes. */
	private ensureWatch(directoryPath: string, directory: WatchedDirectory) {
		if (directory.watcher) {
			return
		}

		try {
			let watcher = watch(directoryPath, {persistent: false}, (_event, name) => {
				if (directory.watcher === watcher) {
					this.onDirectoryChanged(directory, name)
				}
			})
			directory.watcher = watcher
			directory.reportedError = false
			watcher.on('error', error => {
				if (directory.watcher === watcher) {
					this.closeWatch(directory)
					this.reportWatchError(directory, error)
				}
			})
		}
		catch (error) {
			this.reportWatchError(directory, error)
		}
	}

	/** Only invalidate tracked siblings when an operating system omits the changed name. */
	private onDirectoryChanged(directory: WatchedDirectory, name: string | null) {
		let fileName = name === null ? null : this.matchFileName(name)
		for (let uri of directory.files) {
			if (fileName === null || this.files.get(uri)?.fileName === fileName) {
				this.onChanged(uri)
			}
		}
	}

	/** Normalize watcher filenames on Windows, where notification casing can vary. */
	private matchFileName(name: string): string {
		return process.platform === 'win32' ? name.toLowerCase() : name
	}

	/** Report unexpected watcher failures once while metadata checks keep running. */
	private reportWatchError(directory: WatchedDirectory, error: unknown) {
		if (!directory.reportedError && !isMissingFileError(error) && (error as NodeJS.ErrnoException)?.code !== 'EPERM') {
			directory.reportedError = true
			Logger.error(error)
		}
	}

	/** Close a stale watcher before discarding or replacing it. */
	private closeWatch(directory: WatchedDirectory) {
		let watcher = directory.watcher
		directory.watcher = null
		watcher?.close()
	}
}
