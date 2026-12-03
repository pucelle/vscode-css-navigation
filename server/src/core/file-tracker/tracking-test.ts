import * as minimatch from 'minimatch'
import {FileTrackerOptions} from './file-tracker'
import {URI} from 'vscode-uri'
import * as path from 'node:path'
import {GlobPathSharer} from './glob-path-sharer'


export class TrackingTest {

	private includeFileMatcher: minimatch.Minimatch
	private excludeMatcher: minimatch.Minimatch | null
	private alwaysIncludeGlobSharer: GlobPathSharer | null
	private workspacePath: string | undefined
	private watcherExcludeMatchers: minimatch.Minimatch[] = []

	constructor(options: FileTrackerOptions) {
		this.includeFileMatcher = new minimatch.Minimatch(options.includeFileGlobPattern)
		this.excludeMatcher = options.excludeGlobPattern ? new minimatch.Minimatch(options.excludeGlobPattern) : null
		this.alwaysIncludeGlobSharer = options.alwaysIncludeGlobSharer || null
		this.workspacePath = options.startPath
		this.setWatcherExcludePatterns(options.watcherExcludePatterns ?? [])
	}

	/** Returns whether should include path, ignore exclude test. */
	shouldIncludePath(filePath: string): boolean {
		return this.includeFileMatcher.match(filePath)
	}

	/** Returns whether should exclude file or folder path. */
	shouldExcludePath(fsPath: string): boolean {

		// Not always include.
		if (this.alwaysIncludeGlobSharer?.match(fsPath)) {
			return false
		}

		// Be exclude.
		if (this.excludeMatcher && this.excludeMatcher.match(fsPath)) {
			return true
		}

		return false
	}

	/** Match only explicit excludes, even when an always-include pattern also matches. */
	matchesExcludePath(fsPath: string): boolean {
		return !!this.excludeMatcher?.match(fsPath)
	}

	/** Update the rules that affect the client's recursive workspace watcher. */
	setWatcherExcludePatterns(patterns: readonly string[]) {
		let options = {dot: true, nocase: process.platform === 'win32' || process.platform === 'darwin'}
		this.watcherExcludeMatchers = patterns.map(pattern => new minimatch.Minimatch(pattern, options))
	}

	/** Match files and parent directories excluded from recursive watching. */
	matchesWatcherExcludePath(fsPath: string): boolean {
		if (this.watcherExcludeMatchers.length === 0) {
			return false
		}

		let relPath = this.workspacePath ? path.relative(this.workspacePath, fsPath) : ''
		let absolutePath = fsPath.replaceAll(path.sep, '/')
		let relativePath = relPath.replaceAll(path.sep, '/')
		if (!relativePath || path.isAbsolute(relPath) || relativePath === '..' || relativePath.startsWith('../')) {
			return this.matchesWatcherExclude(absolutePath)
		}

		while (relativePath) {
			if (this.matchesWatcherExclude(absolutePath, relativePath)) {
				return true
			}

			absolutePath = absolutePath.slice(0, absolutePath.lastIndexOf('/'))
			relativePath = relativePath.slice(0, Math.max(0, relativePath.lastIndexOf('/')))
		}

		return false
	}

	/** VS Code accepts both absolute patterns and workspace-relative patterns. */
	private matchesWatcherExclude(absolutePath: string, relativePath?: string): boolean {
		return this.watcherExcludeMatchers.some(matcher => matcher.match(absolutePath)
			|| relativePath !== undefined && matcher.match(relativePath))
	}

	/** Open editors can supply supported files outside the workspace scan. */
	shouldTrackOpenedURI(uri: string): boolean {
		let parsed = URI.parse(uri)
		if (parsed.scheme === 'file') {
			return this.shouldIncludePath(parsed.fsPath)
		}

		// Always should track http or https uris.
		if (parsed.scheme === 'http' || parsed.scheme === 'https') {
			return true
		}

		return false
	}

	/** Returns whether should track path. */
	shouldTrackPath(filePath: string): boolean {
		if (!this.includeFileMatcher.match(filePath)) {
			return false
		}

		if (this.shouldExcludePath(filePath)) {
			return false
		}

		return true
	}
}
