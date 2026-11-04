import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {CSSNavigationExtension} from '../client/src/extension'


const STATE = vi.hoisted(() => ({
	clients: [] as any[],
	watchers: [] as any[],
	messages: [] as string[],
	content: 'dist/',
	startup: null as Promise<void> | null,
	shutdown: null as Promise<void> | null,
	config: {} as Record<string, unknown>,
	folder: null as any,
	files: [] as any[],
	workspacePresent: true,
}))


vi.mock('node:fs/promises', () => ({readFile: vi.fn(async () => STATE.content)}))

vi.mock('vscode', () => {
	class Uri {
		scheme = 'file'
		fsPath: string
		constructor(filePath: string) { this.fsPath = filePath }
		toString() { return 'file:///' + this.fsPath }
		static parse(uri: string) { return new Uri(uri.replace('file:///', '')) }
	}
	class RelativePattern {
		base: string
		pattern: string
		constructor(base: string, pattern: string) { this.base = base; this.pattern = pattern }
	}
	STATE.folder = {uri: new Uri('D:/workspace'), name: 'workspace', index: 0}
	STATE.files = [{uri: new Uri('D:/workspace/index.ts')}]

	return {
		Uri,
		RelativePattern,
		workspace: {
			workspaceFolders: [STATE.folder],
			textDocuments: STATE.files,
			getWorkspaceFolder: () => STATE.workspacePresent ? STATE.folder : undefined,
			getConfiguration: () => ({get: (key: string, fallback: unknown) => STATE.config[key] ?? fallback}),
			createFileSystemWatcher: (pattern: RelativePattern) => {
				let callbacks: Array<() => void> = []
				let watcher = {
					pattern: pattern.pattern,
					callbacks,
					dispose: vi.fn(),
					onDidCreate: (callback: () => void) => callbacks.push(callback),
					onDidDelete: (callback: () => void) => callbacks.push(callback),
					onDidChange: (callback: () => void) => callbacks.push(callback),
				}
				STATE.watchers.push(watcher)
				return watcher
			},
		},
		window: {createOutputChannel: () => ({appendLine: (message: string) => STATE.messages.push(message)})},
	}
})

vi.mock('../client/node_modules/vscode-languageclient/lib/node/main.js', () => ({
	TransportKind: {ipc: 1},
	LanguageClient: class {
		started = false
		starting: Promise<void> | null = null
		options: any
		start = vi.fn(() => {
			if (!this.starting) {
				this.starting = (STATE.startup ?? Promise.resolve()).then(() => { this.started = true })
			}
			return this.starting
		})
		dispose = vi.fn(async () => {
			if (!this.started) {
				throw new Error('Cannot stop while starting')
			}
			await (STATE.shutdown ?? Promise.resolve())
		})
		sendNotification = vi.fn(async () => {})
		constructor(_id: string, _name: string, _server: unknown, options: unknown) {
			this.options = options
			STATE.clients.push(this)
		}
	},
}))


let extension: CSSNavigationExtension | undefined
let finishPendingStartup = () => {}


beforeEach(() => {
	vi.useFakeTimers()
	STATE.clients.length = 0
	STATE.watchers.length = 0
	STATE.messages.length = 0
	STATE.content = 'dist/'
	STATE.startup = null
	STATE.shutdown = null
	STATE.workspacePresent = true
	STATE.config = {
		activeHTMLFileExtensions: ['ts'],
		activeCSSFileExtensions: ['css'],
		ignoreFilesBy: ['.gitignore'],
	}
	extension = undefined
	finishPendingStartup = () => {}
})

afterEach(async () => {
	finishPendingStartup()
	await extension?.dispose()
	vi.useRealTimers()
})


describe('Git restart integration with the VS Code client', () => {
	it('does not restart for unchanged ignore rules or metadata-only file notifications', async () => {
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		let watcher = STATE.watchers.find(watcher => watcher.pattern === '.gitignore')
		STATE.content = '# Git checkout\r\ndist/\r\n'
		for (let callback of watcher.callbacks) {
			callback()
			callback()
		}
		await vi.advanceTimersByTimeAsync(250)

		expect(STATE.clients).toHaveLength(1)
		expect(STATE.clients[0].dispose).not.toHaveBeenCalled()
		expect(STATE.clients[0].options.diagnosticCollectionName).toContain(STATE.folder.uri.toString())
	})

	it('waits for in-flight startup and restarts once for an ignore-file event burst', async () => {
		let completeStartup!: () => void
		STATE.startup = new Promise(resolve => { completeStartup = resolve })
		finishPendingStartup = completeStartup
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		let first = STATE.clients[0]
		let watcher = STATE.watchers.find(watcher => watcher.pattern === '.gitignore')
		STATE.content = 'dist/\ncoverage/'
		for (let i = 0; i < 10; i++) {
			for (let callback of watcher.callbacks) {
				callback()
			}
		}
		await vi.advanceTimersByTimeAsync(250)
		expect(first.dispose).not.toHaveBeenCalled()
		expect(extension.ensureClientForOpenedURI(STATE.files[0].uri)).toBe(first)
		expect(STATE.clients).toHaveLength(1)
		completeStartup()
		await vi.advanceTimersByTimeAsync(0)

		expect(first.dispose).toHaveBeenCalledTimes(1)
		expect(STATE.clients).toHaveLength(2)
		expect(STATE.watchers.filter(watcher => watcher.pattern === '**')[0].dispose).toHaveBeenCalledTimes(1)
		expect(STATE.messages.some(message => message.includes('.gitignore rules changed'))).toBe(true)
		await extension.dispose()
		for (let callback of watcher.callbacks) {
			callback()
		}
		await vi.advanceTimersByTimeAsync(1000)
		expect(STATE.clients).toHaveLength(2)
		expect(STATE.watchers.every(watcher => watcher.dispose.mock.calls.length === 1)).toBe(true)
	})

	it('coalesces simultaneous configuration restarts without creating orphan clients', async () => {
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		let restarts = [extension.restartAllClients(), extension.restartAllClients()]
		extension.ensureClients()
		await Promise.all(restarts)
		await vi.advanceTimersByTimeAsync(0)

		expect(STATE.clients).toHaveLength(2)
		expect(STATE.clients[0].dispose).toHaveBeenCalledTimes(1)
		expect(STATE.clients[1].dispose).not.toHaveBeenCalled()
	})

	it('does not watch ignore files when ignoreFilesBy is disabled', async () => {
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		STATE.config.ignoreFilesBy = []
		await extension.restartAllClients()
		let watchers = STATE.watchers.filter(watcher => watcher.dispose.mock.calls.length === 0)

		expect(watchers.map(watcher => watcher.pattern)).toEqual(['**'])
	})

	it('does not let a settings notification revive a client during a full restart', async () => {
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		let finishShutdown!: () => void
		STATE.shutdown = new Promise(resolve => { finishShutdown = resolve })
		let restarting = extension.restartAllClients()
		await vi.advanceTimersByTimeAsync(0)
		await extension.onConfigurationChanged({affectsConfiguration: () => false} as any)
		STATE.shutdown = null
		finishShutdown()
		await restarting
		await vi.advanceTimersByTimeAsync(0)

		expect(STATE.clients).toHaveLength(2)
		expect(STATE.clients[0].sendNotification).not.toHaveBeenCalled()
	})

	it('disposes the client even after its workspace folder has been removed', async () => {
		extension = new CSSNavigationExtension({asAbsolutePath: (file: string) => file} as any)
		await vi.advanceTimersByTimeAsync(0)
		STATE.workspacePresent = false
		await extension.dispose()

		expect(STATE.clients[0].dispose).toHaveBeenCalledTimes(1)
		expect(STATE.watchers.every(watcher => watcher.dispose.mock.calls.length === 1)).toBe(true)
	})
})
