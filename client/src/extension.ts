import * as path from 'path'
import {readFile} from 'node:fs/promises'
import * as vscode from 'vscode'
import {LanguageClient, LanguageClientOptions, ServerOptions, TransportKind} from 'vscode-languageclient/node'
import {getOutmostWorkspaceURI, getPathExtension, generateGlobPatternFromExtensions, getTimeMarker, fetchAsText} from './utils'
import {shouldRestartForConfigurationChange} from './configuration'
import {WorkspaceClient} from './workspace-client'
import {IgnoreFileChange} from './ignore-file-change'


/** Wire shape of the `definitions` / `references` server responses. */
interface LocationsResponse {
	data: {
		uri: string
		range: {
			start: {line: number, character: number}
			end: {line: number, character: number}
		}
	}[] | null
}


process.on('unhandledRejection', function(reason) {
	console.log('Unhandled Rejection: ', reason)
})


let extension: CSSNavigationExtension

/** Which classname should to be included. */
interface AddDiagnosticIgnoredClassNameArguments {
	className: string
	target: 'workspace' | 'user'
	uri: string
}

/** Output interface to activate plugin. */
export function activate(context: vscode.ExtensionContext): CSSNavigationExtension {
	extension = new CSSNavigationExtension(context)

	// Register command.
	const moveCursorForwardCommand = vscode.commands.registerCommand(
		'CSSNavigation.moveCursorForward',
		() => {
			const editor = vscode.window.activeTextEditor
			if (!editor) {
				return
			}

			const currentPosition = editor.selection.active

			const newPosition = currentPosition.with(
				currentPosition.line,
				Math.max(0, currentPosition.character - 1)
			)
	 
			editor.selection = new vscode.Selection(newPosition, newPosition)
		}
	)

	context.subscriptions.push(moveCursorForwardCommand)


	// Register command.
	const peekDefinitionsCommand = vscode.commands.registerCommand(
		'CSSNavigation.peekDefinitions',
		async (uri: string, position: vscode.Position) => {
			const theURI = vscode.Uri.parse(uri)
			const client = extension.ensureClientForOpenedURI(theURI)

			if (!client) {
				return
			}

			const tokenSource = new vscode.CancellationTokenSource()

			const result = await client.sendRequest<LocationsResponse>(
				'definitions',
				{uri, position},
				tokenSource.token
			)
			
			const definitions = result.data
			if (definitions && definitions.length > 0) {
				await vscode.commands.executeCommand(
					'editor.action.peekLocations',
					vscode.Uri.parse(uri),
					new vscode.Position(position.line, position.character),
					definitions.map(d => {
						return new vscode.Location(
							vscode.Uri.parse(d.uri.toString()),
							new vscode.Range(
								new vscode.Position(d.range.start.line, d.range.start.character),
								new vscode.Position(d.range.end.line, d.range.end.character),
							)
						)
					}),
					'peek'
				)
			}
		}
	)

	const peekReferencesCommand = vscode.commands.registerCommand(
		'CSSNavigation.peekReferences',
		async (uri: string, position: vscode.Position) => {
			const theURI = vscode.Uri.parse(uri)
			const client = extension.ensureClientForOpenedURI(theURI)

			if (!client) {
				return
			}

			const tokenSource = new vscode.CancellationTokenSource()

			const result = await client.sendRequest<LocationsResponse>(
				'references',
				{uri, position},
				tokenSource.token
			)

			const references = result.data
			if (references && references.length > 0) {
				await vscode.commands.executeCommand(
					'editor.action.peekLocations',
					vscode.Uri.parse(uri),
					new vscode.Position(position.line, position.character),
					references.map(d => {
						return new vscode.Location(
							vscode.Uri.parse(d.uri.toString()),
							new vscode.Range(
								new vscode.Position(d.range.start.line, d.range.start.character),
								new vscode.Position(d.range.end.line, d.range.end.character),
							)
						)
					}),
					'peek'
				)
			}
		}
	)

	context.subscriptions.push(peekDefinitionsCommand, peekReferencesCommand)

	const addDiagnosticIgnoredClassNameCommand = vscode.commands.registerCommand(
		'CSSNavigation.addDiagnosticIgnoredClassName',
		(args: AddDiagnosticIgnoredClassNameArguments) => extension.addDiagnosticIgnoredClassName(args)
	)

	context.subscriptions.push(addDiagnosticIgnoredClassNameCommand)


	// Register a content provider to open remote URI.
	const httpProvider = new class implements vscode.TextDocumentContentProvider {
		provideTextDocumentContent(myURI: vscode.Uri, token: vscode.CancellationToken): Promise<string> {
			return fetchAsText(myURI.path, token)
		}
	}

	context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('css-nav-uri', httpProvider))


	// Register language server.
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('CSSNavigation') || event.affectsConfiguration('files.watcherExclude')) {
				void extension.onConfigurationChanged(event)
			}
		}),

		vscode.workspace.onDidOpenTextDocument((document: vscode.TextDocument) => {
			extension.ensureClientForOpenedURI(document.uri)
		}),

		vscode.workspace.onDidChangeWorkspaceFolders(event => {
			for (const folder of event.removed) {
				void extension.stopClient(folder)
			}

			// Even only removes a folder, we may still need to restart all servers for every folder,
			// because some client folder may be contained in removed folders.
			extension.ensureClients()
		})
	)

	return extension
}

/** Output interface to deactivate plugin. */
export function deactivate(): Promise<void> {
	return extension.dispose()
}


export class CSSNavigationExtension {
	
	/** Channel public for testing. */
	channel = vscode.window.createOutputChannel('CSS Navigation', {log: true})

	private context: vscode.ExtensionContext
	private config!: vscode.WorkspaceConfiguration

	/** One lifecycle owner per workspace, retained through startup and shutdown. */
	private clients = new Map<string, WorkspaceClient<LanguageClient>>()

	/** Ignore observers live across individual server restarts. */
	private ignoreFileWatchers = new Map<string, vscode.Disposable[]>()

	/** Broad filesystem watchers owned by individual client instances. */
	private clientResources = new Map<LanguageClient, vscode.Disposable[]>()

	/** Workspaces being permanently stopped cannot be recreated by concurrent editor events. */
	private stoppingWorkspaces = new Set<string>()

	/** Suspend implicit starts while rebuilding all workspace clients. */
	private suspended = false

	/** Prevent late watcher notifications from reviving a deactivated extension. */
	private disposed = false

	/** Coalesce simultaneous configuration-driven full restarts. */
	private restartingAll: Promise<void> | null = null

	constructor(context: vscode.ExtensionContext) {
		this.context = context
		this.loadConfig()
		this.ensureClients()
	}

	/** Load or reload configuration. */
	loadConfig() {
		this.config = vscode.workspace.getConfiguration('CSSNavigation')
	}

	/** Get configuration object. */
	private getConfigObject(uri?: vscode.Uri): Configuration {
		const config = uri ? vscode.workspace.getConfiguration('CSSNavigation', uri) : this.config
		let watcherExcludes = vscode.workspace.getConfiguration('files', uri).get<Record<string, boolean>>('watcherExclude', {})

		return {
			enableGoToDefinition: config.get('enableGoToDefinition', true),
			enableCompletions: config.get('enableCompletions', true),
			enableCustomTagCompletion: config.get('enableCustomTagCompletion', true),
			enableWorkspaceSymbols: config.get('enableWorkspaceSymbols', true),
			enableFindAllReferences: config.get('enableFindAllReferences', true),
			enableHover: config.get('enableHover', true),
			enableCSSVariableColorPreview: config.get('enableCSSVariableColorPreview', true),
			enableClassNameDefinitionDiagnostic: config.get('enableClassNameDefinitionDiagnostic', true),
			enableClassNameReferenceDiagnostic: config.get('enableClassNameReferenceDiagnostic', false),
			enableDefinitionCodeLens: config.get('enableDefinitionCodeLens', false),
			enableReferenceCodeLens: config.get('enableReferenceCodeLens', false),

			disableOwnCSSVariableCompletion: config.get('disableOwnCSSVariableCompletion', false),
			enableLogLevelMessage: config.get('enableLogLevelMessage', false),

			activeHTMLFileExtensions: config.get('activeHTMLFileExtensions', []),
			activeCSSFileExtensions: config.get('activeCSSFileExtensions', []),
			excludeGlobPatterns: config.get('excludeGlobPatterns') || [],
			watcherExcludePatterns: Object.keys(watcherExcludes).filter(pattern => watcherExcludes[pattern]),
			alwaysIncludeGlobPatterns: config.get('alwaysIncludeGlobPatterns', []),
			jsClassNameReferenceNames: config.get('jsClassNameReferenceNames', []),
			diagnosticIgnoredClassNames: config.get('diagnosticIgnoredClassNames', []),

			ignoreSameNameCSSFile: config.get('ignoreSameNameCSSFile', true),
			ignoreCustomAndComponentTagDefinition: config.get('ignoreCustomAndComponentTagDefinition', false),
			ignoreFilesBy: config.get('ignoreFilesBy', []),

			maxHoverStylePropertyCount: config.get('maxHoverStylePropertyCount', 0),
			enableGlobalEmbeddedCSS: config.get('enableGlobalEmbeddedCSS', false),
			maxFileCount: config.get('maxFileCount', 1000),
		}
	}

	/** Restart only when a setting changes tracked files or parsed document structure. */
	async onConfigurationChanged(event: vscode.ConfigurationChangeEvent) {
		this.loadConfig()

		if (shouldRestartForConfigurationChange(section => event.affectsConfiguration(section))) {
			await this.restartAllClients()
			return
		}

		await Promise.all([...this.clients.entries()].map(async ([workspaceURI, lifecycle]) => {
			if (this.suspended || this.disposed || this.stoppingWorkspaces.has(workspaceURI)) {
				return
			}

			let configuration = this.getConfigObject(vscode.Uri.parse(workspaceURI))
			let client = lifecycle.ensure()
			if (!client) {
				return
			}

			try {
				await client.start()
				if (this.suspended || this.disposed || this.stoppingWorkspaces.has(workspaceURI)) {
					return
				}
				await client.sendNotification('workspace/didChangeConfiguration', {settings: configuration})
			}
			catch (err) {
				this.showChannelMessage(getTimeMarker() + `Failed to update configuration for "${workspaceURI}": ${String(err)}`)
			}
		}))
	}

	/** Persist one diagnostic suppression at the scope selected by a quick fix. */
	async addDiagnosticIgnoredClassName(args: AddDiagnosticIgnoredClassNameArguments) {
		const uri = vscode.Uri.parse(args.uri)
		const config = vscode.workspace.getConfiguration('CSSNavigation', uri)
		const key = 'diagnosticIgnoredClassNames'
		const className = args.className.trim().replace(/^\./, '')
		if (!className) {
			return
		}

		const inspected = config.inspect<string[]>(key)
		const isWorkspace = args.target === 'workspace'
		const names = isWorkspace
			? [...config.get<string[]>(key, [])]
			: [...inspected?.globalValue ?? []]

		if (!names.includes(className)) {
			names.push(className)
			await config.update(
				key,
				names,
				isWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global
			)
		}

		if (!isWorkspace && (inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined)) {
			void vscode.window.showInformationMessage(
				`Added "${className}" to User Settings. A workspace-specific ignored-class list may override it here.`
			)
		}
	}

	/** Sync server with workspace folders. */
	ensureClients() {
		if (this.suspended || this.disposed) {
			return
		}

		let searchAcrossWorkspaceFolders: boolean = this.config.get('searchAcrossWorkspaceFolders', false)

		if (searchAcrossWorkspaceFolders) {
			for (const workspaceFolder of vscode.workspace.workspaceFolders || []) {
				this.ensureClientForWorkspace(workspaceFolder)
			}
		}
		else {
			for (const document of vscode.workspace.textDocuments) {
				this.ensureClientForOpenedURI(document.uri)
			}
		}
	}

	/** Make sure client to be started for workspace folder. */
	private ensureClientForWorkspace(workspaceFolder: vscode.WorkspaceFolder): LanguageClient | null {
		if (this.suspended || this.disposed) {
			return null
		}

		let workspaceURI = workspaceFolder.uri.toString()
		let workspaceURIs = (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.toString())
		let outmostWorkspaceURI = getOutmostWorkspaceURI(workspaceURI, workspaceURIs)

		//was covered by another folder, stop it
		if (outmostWorkspaceURI && workspaceURI !== outmostWorkspaceURI && this.clients.has(workspaceURI)) {
			void this.stopClient(workspaceFolder)
		}
		
		if (!outmostWorkspaceURI || this.stoppingWorkspaces.has(outmostWorkspaceURI)) {
			return null
		}

		let lifecycle = this.clients.get(outmostWorkspaceURI)
		if (!lifecycle) {
			let folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(outmostWorkspaceURI))
			if (!folder) {
				return null
			}

			lifecycle = new WorkspaceClient(
				() => this.createClientFor(folder),
				client => this.releaseClientResources(client),
				error => this.reportClientError(folder, error),
			)

			this.clients.set(outmostWorkspaceURI, lifecycle)
			this.watchGitIgnoreFile(folder)
		}

		return lifecycle.ensure()
	}

	/** If client and server is not exist for workspace, start it. */
	ensureClientForOpenedURI(uri: vscode.Uri): LanguageClient | null {
		if (uri.scheme !== 'file') {
			return null
		}

		const activeHTMLFileExtensions: string[] = this.config.get('activeHTMLFileExtensions', [])
		const activeCSSFileExtensions: string[] = this.config.get('activeCSSFileExtensions', [])
		const extension = getPathExtension(uri.fsPath)
		
		if (!activeHTMLFileExtensions.includes(extension) && !activeCSSFileExtensions.includes(extension)) {
			return null
		}

		// Not in any workspace.
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri)
		if (!workspaceFolder) {
			return null
		}

		return this.ensureClientForWorkspace(workspaceFolder)
	}

	/** Create a client; its lifecycle owner controls asynchronous startup and disposal. */
	private createClientFor(workspaceFolder: vscode.WorkspaceFolder): LanguageClient {
		let workspaceFolderPath = workspaceFolder.uri.fsPath
		let activeHTMLFileExtensions: string[] = this.config.get('activeHTMLFileExtensions', [])
		let activeCSSFileExtensions: string[] = this.config.get('activeCSSFileExtensions', [])
		let searchAcrossWorkspaceFolders: boolean = this.config.get('searchAcrossWorkspaceFolders', false)

		let serverModule = this.context.asAbsolutePath(
			path.join('server', 'out', 'server.js')
		)
		
		// One port for only one server to debug should be ok.
		let debugOptions = {execArgv: ["--nolazy", '--inspect=6009']}

		let serverOptions: ServerOptions = {
			run: {module: serverModule, transport: TransportKind.ipc},
			debug: {module: serverModule, transport: TransportKind.ipc, options: debugOptions},
		}

		// To notify open / close / content changed for html & css files in specified range, and provide language service.
		let htmlCSSPattern = generateGlobPatternFromExtensions([...activeHTMLFileExtensions, ...activeCSSFileExtensions])
		let configuration = this.getConfigObject(workspaceFolder.uri)

		let fileEvents = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(workspaceFolderPath, '**'))

		let clientOptions: LanguageClientOptions = {
			diagnosticCollectionName: 'css-navigation-' + workspaceFolder.uri.toString(),
			documentSelector: [{
				scheme: 'file',
				//language: 'plaintext', //plaintext is not work, just ignore it if match all plaintext files
				pattern: searchAcrossWorkspaceFolders ? htmlCSSPattern : `${workspaceFolderPath}/${htmlCSSPattern}`
			}],

			// `connection.console` will use this channel as output channel.
			outputChannel: this.channel,
			
			synchronize: {
				// Same as client.register(DidChangeConfigurationNotification.type),
				// config section changes will be captured by `onDidChangeConfiguration` in server.
				//configurationSection: 'CSSNavigation',
				
				// To notify the server workspace file or folder changes,
				// no matter changes come from vscode or outside, and trigger `onDidChangeWatchedFiles`.
				fileEvents,
			},

			initializationOptions: {
				workspaceFolderPath,
				configuration,
			},
		}

		let client: LanguageClient
		try {
			client = new LanguageClient('css-navigation', 'CSS Navigation', serverOptions, clientOptions)
		}
		catch (error) {
			fileEvents.dispose()
			throw error
		}

		this.clientResources.set(client, [fileEvents])

		this.showChannelMessage(
			getTimeMarker()
			+ `📁 Client for workspace "${workspaceFolder.name}" starting`
			+ (searchAcrossWorkspaceFolders ? ', and search across all workspace folders.' : '')
		)

		return client
	}

	/** Release a stopped client's watchers without touching a replacement's resources. */
	private releaseClientResources(client: LanguageClient) {
		for (let resource of this.clientResources.get(client) ?? []) {
			resource.dispose()
		}
		this.clientResources.delete(client)
	}

	/** Preserve stacks and identify which workspace lifecycle failed. */
	private reportClientError(workspaceFolder: vscode.WorkspaceFolder, error: unknown) {
		let message = error instanceof Error ? error.stack ?? error.message : String(error)
		this.showChannelMessage(getTimeMarker() + `❌ Client for workspace "${workspaceFolder.name}": ${message}`)
	}

	/** Coalesce restarts for changed ignore rules without dropping the lifecycle owner. */
	private async restartClient(workspaceFolder: vscode.WorkspaceFolder, reason: string) {
		let lifecycle = this.clients.get(workspaceFolder.uri.toString())
		if (!lifecycle || this.suspended || this.disposed) {
			return
		}

		this.showChannelMessage(getTimeMarker() + `Restarting workspace "${workspaceFolder.name}": ${reason}`)
		await lifecycle.restart()
	}

	/** Stop one client and matched server. */
	async stopClient(workspaceFolder: vscode.WorkspaceFolder) {
		this.unwatchLastWatchedGitIgnoreFile(workspaceFolder)

		let uri = workspaceFolder.uri.toString()
		let lifecycle = this.clients.get(uri)
		if (lifecycle) {
			this.stoppingWorkspaces.add(uri)
			try {
				await lifecycle.stop()
			}
			catch (err) {
				this.reportClientError(workspaceFolder, err)
			}
			finally {
				if (this.clients.get(uri) === lifecycle) {
					this.clients.delete(uri)
				}
				this.stoppingWorkspaces.delete(uri)
			}

			this.showChannelMessage(getTimeMarker() + `Client for workspace folder "${workspaceFolder.name}" stopped`)
		}
	}

	/** Push message to output channel. */
	private showChannelMessage(message: string) {
		this.channel.appendLine(message)
	}
	
	/** Restart all clients and servers. */
	async restartAllClients() {
		if (!this.restartingAll) {
			this.showChannelMessage(getTimeMarker() + 'Restarting workspace clients: file-tracking configuration changed')
			this.restartingAll = this.stopAllClients().finally(() => {
				this.restartingAll = null
				this.ensureClients()
			})
		}
		return this.restartingAll
	}

	/** Stop all clients and servers. */
	async stopAllClients() {
		let promises: Promise<void>[] = []
		let wasSuspended = this.suspended
		this.suspended = true

		// Snapshot the keys, since `stopClient` mutates the map while we iterate.
		for (let uri of [...this.clients.keys()]) {
			let workspaceURI = vscode.Uri.parse(uri)

			let workspaceFolder = vscode.workspace.getWorkspaceFolder(workspaceURI) ?? {
				uri: workspaceURI,
				name: path.basename(workspaceURI.fsPath),
				index: 0,
			}

			promises.push(this.stopClient(workspaceFolder))
		}

		// Actually wait for every server to shut down before returning, so a following
		// `ensureClients()` (on restart) can't spin up duplicate servers for the same folder.
		try {
			await Promise.all(promises)
		}
		finally {
			this.suspended = wasSuspended
		}
	}

	/** Stop clients and observers permanently during extension deactivation. */
	async dispose() {
		this.disposed = true
		await this.stopAllClients()
		for (let resources of this.ignoreFileWatchers.values()) {
			for (let resource of resources) {
				resource.dispose()
			}
		}
		this.ignoreFileWatchers.clear()
	}
	
	/** Observe configured root ignore files, ignoring Git events that do not change rules. */
	private watchGitIgnoreFile(workspaceFolder: vscode.WorkspaceFolder) {
		this.unwatchLastWatchedGitIgnoreFile(workspaceFolder)
		let names = this.getConfigObject(workspaceFolder.uri).ignoreFilesBy
		let resources: vscode.Disposable[] = []

		for (let name of new Set(names)) {
			let watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(workspaceFolder.uri.fsPath, name))

			let changes = new IgnoreFileChange(
				() => this.readIgnoreFile(path.join(workspaceFolder.uri.fsPath, name)),
				() => this.restartClient(workspaceFolder, `${name} rules changed`),
				error => this.reportClientError(workspaceFolder, error),
			)

			watcher.onDidCreate(() => changes.notify())
			watcher.onDidDelete(() => changes.notify())
			watcher.onDidChange(() => changes.notify())
			resources.push(watcher, changes)
		}

		this.ignoreFileWatchers.set(workspaceFolder.uri.fsPath, resources)
	}

	/** Missing files have no rules; permission and other I/O failures remain visible. */
	private async readIgnoreFile(filePath: string): Promise<string | null> {
		try {
			return await readFile(filePath, 'utf8')
		}
		catch (error) {
			if (typeof error === 'object' && error !== null && 'code' in error
				&& (error.code === 'ENOENT' || error.code === 'ENOTDIR')
			) {
				return null
			}
			throw error
		}
	}

	/** Dispose observers and remove ownership so late events cannot restart the folder. */
	private unwatchLastWatchedGitIgnoreFile(workspaceFolder: vscode.WorkspaceFolder) {
		let resources = this.ignoreFileWatchers.get(workspaceFolder.uri.fsPath) ?? []
		this.ignoreFileWatchers.delete(workspaceFolder.uri.fsPath)
		for (let resource of resources) {
			resource.dispose()
		}
	}
}
