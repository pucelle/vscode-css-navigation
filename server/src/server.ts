import * as path from 'path'
import {
	createConnection,
	TextDocuments,
	ProposedFeatures,
	InitializeParams,
	TextDocumentPositionParams,
	TextDocumentSyncKind,
	Location,
	WorkspaceSymbolParams,
	SymbolInformation,
	Connection,
	CompletionItem,
	ReferenceParams,
	TextDocumentChangeEvent,
	HoverParams,
	Hover,
	DocumentColorParams,
	ColorInformation,
	CodeLens,
	CodeLensParams,
	CodeActionParams,
	CodeAction,
	PrepareRenameParams,
	RenameParams,
	WorkspaceEdit,
} from 'vscode-languageserver/node'
import {Position, TextDocument} from 'vscode-languageserver-textdocument'
import {HTMLServiceMap, CSSServiceMap, ClassNamesInJS} from './languages'
import {generateGlobPatternByExtensions, generateGlobPatternByPatterns, getPathExtension} from './utils'
import {Ignore, Logger} from './core'
import {findDefinitions} from './definition'
import {getCompletionItems} from './completion'
import {findReferences} from './reference'
import {findHover} from './hover'
import {getCSSVariableColors} from './css-variable-color'
import {getDiagnostics, updateDiagnosticIgnoredClassNameMatcher} from './diagnostic'
import {getCodeLens} from './code-lens'
import {GlobPathSharer} from './core/file-tracker/glob-path-sharer'
import {getCodeActions} from './code-action'
import {prepareRename, rename, PrepareRenameResult} from './rename'
import {DiagnosticScheduler} from './diagnostic-scheduler'


let connection: Connection = createConnection(ProposedFeatures.all)
let configuration: Configuration
let documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument)
let server: CSSNavigationServer



//////// Debug Help
// 1. How to inspect textmate tokens: Ctrl + Shift + P, then choose `Inspect Editor Tokens and Scopes`
// 2. How to inspect completion details: Ctrl + /


// Server side request handlers.
connection.onRequest('definitions', async({uri, position}: {uri: string, position: Position}) => {
	let document = documents.get(uri)
	if (!document) {
		return {
			success: false,
			data: null,
		}
	}

	return {
		success: true,
		data: await server.getDefinitions(document, position),
	}
})

// Server side request handlers.
connection.onRequest('references', async({uri, position}: {uri: string, position: Position}) => {
	let document = documents.get(uri)
	if (!document) {
		return {
			success: false,
			data: null,
		}
	}

	return {
		success: true,
		data: await server.getReferences(document, position)
	}
})



// Do initializing.
connection.onInitialize((params: InitializeParams) => {
	let options = params.initializationOptions as InitializationOptions
	configuration = options.configuration
	updateDiagnosticIgnoredClassNameMatcher(configuration.diagnosticIgnoredClassNames)
	server = new CSSNavigationServer(options)


	// Initialize console channel and log level.
	Logger.setLogEnabled(configuration.enableLogLevelMessage)
	Logger.pipeTo(connection)


	// Print error messages after unhandled rejection promise.
	process.on('unhandledRejection', function(reason) {
		Logger.warn("Unhandled Rejection: " + String(reason))
	})


	return {
		capabilities: {
			textDocumentSync: {
				openClose: true,
				change: TextDocumentSyncKind.Full
			},
			completionProvider: {
				resolveProvider: false,

				// #: id
				// .: class or css module dot
				// -: css variable
				// [: before css module property
				// '": css module property
				triggerCharacters: ['.', '#', '-', '[', '"', "'"],
			},
			definitionProvider: true,
			referencesProvider: true,
			workspaceSymbolProvider: true,
			hoverProvider: true,
			codeLensProvider: {resolveProvider: false},
			colorProvider: true,
			codeActionProvider: true,
			renameProvider: {prepareProvider: true},
		}
	}
})

// Listening events.
connection.onInitialized(() => {
	connection.onDefinition(Logger.logQuerierExecutedTime(server.provideDefinitions.bind(server), 'definition'))
	connection.onWorkspaceSymbol(Logger.logQuerierExecutedTime(server.provideSymbols.bind(server), 'workspace symbol'))
	connection.onCompletion(Logger.logQuerierExecutedTime(server.provideCompletionItems.bind(server), 'completion'))
	connection.onReferences(Logger.logQuerierExecutedTime(server.provideReferences.bind(server), 'reference'))
	connection.onHover(Logger.logQuerierExecutedTime(server.provideHover.bind(server), 'hover'))
	connection.onCodeLens(Logger.logQuerierExecutedTime(server.provideCodeLens.bind(server), 'codeLens'))
	connection.onCodeAction(server.provideCodeActions.bind(server))
	connection.onPrepareRename(Logger.logQuerierExecutedTime(server.providePrepareRename.bind(server), 'prepare rename'))
	connection.onRenameRequest(Logger.logQuerierExecutedTime(server.provideRename.bind(server), 'rename'))
	connection.onDocumentColor(async (params) => {
		try {
			return await server.provideDocumentCSSVariableColors(params, Logger.getTimestamp())
		}
		catch (err) {
			Logger.error(err)
			return []
		}
	})

	// Just ensure no error happens.
	connection.onColorPresentation(() => [])
})

connection.onDidChangeConfiguration(params => {
	void server.onUpdatedConfiguration(params.settings as Configuration)
})

connection.onShutdown(() => server?.dispose())
documents.listen(connection)
connection.listen()



class CSSNavigationServer {

	private options: InitializationOptions
	private cssServiceMap: CSSServiceMap
	private htmlServiceMap: HTMLServiceMap
	private diagnosedVersionMap: Map<string, number> = new Map()

	/** Shared queue for edit-driven and whole-workspace diagnostic refreshes. */
	private diagnostics: DiagnosticScheduler

	constructor(options: InitializationOptions) {
		this.options = options
		ClassNamesInJS.initWildNames(configuration.jsClassNameReferenceNames)
		
		let startPath = options.workspaceFolderPath
		
		let alwaysIncludeGlobPattern = configuration.alwaysIncludeGlobPatterns
			? generateGlobPatternByPatterns(configuration.alwaysIncludeGlobPatterns)
			: undefined

		// Shared glob querying.
		let alwaysIncludeGlobSharer = alwaysIncludeGlobPattern ? new GlobPathSharer(alwaysIncludeGlobPattern, startPath) : undefined

		let maxFileCount = configuration.maxFileCount;

		this.htmlServiceMap = new HTMLServiceMap(documents, connection.window, {
			includeFileGlobPattern: generateGlobPatternByExtensions(configuration.activeHTMLFileExtensions)!,
			excludeGlobPattern: generateGlobPatternByPatterns(configuration.excludeGlobPatterns) || undefined,
			alwaysIncludeGlobSharer,
			startPath,
			ignoreFilesBy: configuration.ignoreFilesBy as Ignore[],
			watcherExcludePatterns: configuration.watcherExcludePatterns,
			watchTargetedFiles: true,

			// By default track at most 1000 html like files.
			maxFileCount,

			// Release resources if has not been used for 30 mins.
			releaseTimeoutMs: 30 * 60 * 1000,
		}, configuration)

		this.cssServiceMap = new CSSServiceMap(documents, connection.window, {
			includeFileGlobPattern: generateGlobPatternByExtensions(configuration.activeCSSFileExtensions)!,
			excludeGlobPattern: generateGlobPatternByPatterns(configuration.excludeGlobPatterns) || undefined,
			alwaysIncludeGlobSharer,
			startPath,
			ignoreFilesBy: configuration.ignoreFilesBy as Ignore[],
			watcherExcludePatterns: configuration.watcherExcludePatterns,
			watchTargetedFiles: true,

			// By default track at most 1000 css files.
			maxFileCount,
		}, configuration)

		this.htmlServiceMap.bindCSSServiceMap(this.cssServiceMap)
		
		this.diagnostics = new DiagnosticScheduler({
			getDocument: uri => documents.get(uri),
			diagnose: document => getDiagnostics(document, this.htmlServiceMap, this.cssServiceMap, configuration),
			publish: (document, diagnostics) => connection.sendDiagnostics({
				uri: document.uri,
				version: document.version,
				diagnostics,
			}),
		})


		// All these events can't register for twice, or the first one will not work.

		documents.onDidChangeContent(async (event: TextDocumentChangeEvent<TextDocument>) => {
			let map = this.pickServiceMap(event.document)
			map?.onDocumentOpenOrContentChanged(event.document)

			// Update class name diagnostic results.
			if (configuration.enableClassNameDefinitionDiagnostic || configuration.enableClassNameReferenceDiagnostic) {
				await server.diagnoseOpenedOrChanged(event.document)
			}
		})

		documents.onDidSave((event: TextDocumentChangeEvent<TextDocument>) => {
			let map = this.pickServiceMap(event.document)
			map?.onDocumentSaved(event.document)
		})

		documents.onDidClose((event: TextDocumentChangeEvent<TextDocument>) => {
			let map = this.pickServiceMap(event.document)
			map?.onDocumentClosed(event.document)
			this.diagnosedVersionMap.delete(event.document.uri)
			this.diagnostics.close(event.document.uri)
			void connection.sendDiagnostics({uri: event.document.uri, diagnostics: []}).catch(Logger.error)
		})

		connection.onDidChangeWatchedFiles((params) => {
			void this.htmlServiceMap.onWatchedFileOrFolderChanged(params).catch(Logger.error)
			void this.cssServiceMap.onWatchedFileOrFolderChanged(params).catch(Logger.error)
		})

		Logger.log(`📁 Server for workspace "${path.basename(this.options.workspaceFolderPath)}" started.`)
	}

	/** Release HTML import ownership before stopping the stylesheet tracker. */
	dispose() {
		this.htmlServiceMap.dispose()
		this.cssServiceMap.dispose()
	}

	private pickServiceMap(document: TextDocument): HTMLServiceMap | CSSServiceMap | null {
		let uri = document.uri
		let documentExtension = getPathExtension(uri)
		let isHTMLFile = configuration.activeHTMLFileExtensions.includes(documentExtension)
		let isCSSFile = configuration.activeCSSFileExtensions.includes(documentExtension)

		if (isHTMLFile) {
			return this.htmlServiceMap
		}
		else if (isCSSFile) {
			return this.cssServiceMap
		}
		else {
			return null
		}
	}

	/** Get definitions by document and position. */
	async getDefinitions(document: TextDocument, position: Position): Promise<Location[] | null> {
		let offset = document.offsetAt(position)
		return findDefinitions(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Get references by document and position. */
	async getReferences(document: TextDocument, position: Position): Promise<Location[] | null> {
		let offset = document.offsetAt(position)
		return findReferences(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration, true)
	}

	private updateTimestamp(time: number) {
		this.htmlServiceMap.updateTimestamp(time)
		this.cssServiceMap.updateTimestamp(time)
	}

	/** Provide finding definitions service. */
	async provideDefinitions(params: TextDocumentPositionParams, time: number): Promise<Location[] | null> {
		if (!configuration.enableGoToDefinition) {
			return null
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return null
		}

		let position = params.position
		let offset = document.offsetAt(position)

		return findDefinitions(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide finding symbol service. */
	async provideSymbols(symbol: WorkspaceSymbolParams, time: number): Promise<SymbolInformation[] | null> {
		if (!configuration.enableWorkspaceSymbols) {
			return null
		}

		this.updateTimestamp(time)

		let query = symbol.query

		// Returns nothing if haven't inputted.
		if (!query) {
			return null
		}

		let symbols: SymbolInformation[] = []
		symbols.push(...await this.cssServiceMap.findSymbols(query))

		if (configuration.enableGlobalEmbeddedCSS) {
			symbols.push(...await this.htmlServiceMap.findSymbols(query))
		}

		return symbols
	}

	/** Provide auto completion service for HTML or CSS document. */
	async provideCompletionItems(params: TextDocumentPositionParams, time: number): Promise<CompletionItem[] | null> {
		if (!configuration.enableCompletions) {
			return null
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return null
		}

		// HTML or CSS file.
		let position = params.position
		let offset = document.offsetAt(position)

		return getCompletionItems(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide finding reference service. */
	async provideReferences(params: ReferenceParams, time: number): Promise<Location[] | null> {
		if (!configuration.enableFindAllReferences) {
			return null
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return null
		}

		let position = params.position
		let offset = document.offsetAt(position)

		return findReferences(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration, false)
	}

	/** Validate and identify a class or id rename target. */
	async providePrepareRename(params: PrepareRenameParams, time: number): Promise<PrepareRenameResult | null> {
		this.updateTimestamp(time)

		let document = documents.get(params.textDocument.uri)
		if (!document) {
			return null
		}

		return prepareRename(document, document.offsetAt(params.position), this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide a workspace-wide class or id rename. */
	async provideRename(params: RenameParams, time: number): Promise<WorkspaceEdit | null> {
		this.updateTimestamp(time)

		let document = documents.get(params.textDocument.uri)
		if (!document) {
			return null
		}

		return rename(document, document.offsetAt(params.position), params.newName, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide finding hover service. */
	async provideHover(params: HoverParams, time: number): Promise<Hover | null> {
		if (!configuration.enableHover) {
			return null
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return null
		}

		let position = params.position
		let offset = document.offsetAt(position)
		
		return findHover(document, offset, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide finding code lens service. */
	async provideCodeLens(params: CodeLensParams, time: number): Promise<CodeLens[] | null> {
		if (!configuration.enableDefinitionCodeLens && !configuration.enableReferenceCodeLens) {
			return null
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return null
		}

		return getCodeLens(document, this.htmlServiceMap, this.cssServiceMap, configuration)
	}

	/** Provide document css variable color service. */
	async provideDocumentCSSVariableColors(params: DocumentColorParams, time: number): Promise<ColorInformation[]> {
		if (!configuration.enableCSSVariableColorPreview) {
			return []
		}

		this.updateTimestamp(time)

		let documentIdentifier = params.textDocument
		let document = documents.get(documentIdentifier.uri)

		if (!document) {
			return []
		}

		return (await getCSSVariableColors(document, this.htmlServiceMap, this.cssServiceMap, configuration)) ?? []
	}

	/** Provide code action for ignore class name diagnostics. */
	provideCodeActions(params: CodeActionParams): CodeAction[] {
		return getCodeActions(params)
	}

	/** Apply settings that don't require rebuilding the tracked workspace. */
	async onUpdatedConfiguration(nextConfiguration: Configuration) {
		let watcherExcludes = nextConfiguration.watcherExcludePatterns ?? []
		if (!sameStringArray(configuration.watcherExcludePatterns ?? [], watcherExcludes)) {
			this.htmlServiceMap.updateWatcherExcludePatterns(watcherExcludes)
			this.cssServiceMap.updateWatcherExcludePatterns(watcherExcludes)
		}

		let didIgnoredClassNamesChange = !sameStringArray(
			configuration.diagnosticIgnoredClassNames,
			nextConfiguration.diagnosticIgnoredClassNames,
		)
		let shouldRefreshDiagnostics
			= configuration.enableClassNameDefinitionDiagnostic !== nextConfiguration.enableClassNameDefinitionDiagnostic
				|| configuration.enableClassNameReferenceDiagnostic !== nextConfiguration.enableClassNameReferenceDiagnostic
				|| didIgnoredClassNamesChange

		Object.assign(configuration, nextConfiguration)
		Logger.setLogEnabled(configuration.enableLogLevelMessage)
		if (didIgnoredClassNamesChange) {
			updateDiagnosticIgnoredClassNameMatcher(configuration.diagnosticIgnoredClassNames)
		}

		if (shouldRefreshDiagnostics) {
			await Promise.all(documents.all().map(document => {
				this.diagnosedVersionMap.set(document.uri, document.version)
				return this.diagnostics.schedule(document)
			}))
		}
	}

	/** Diagnose class names for a changed document. */
	async diagnoseOpenedOrChanged(document: TextDocument) {
		let documentExtension = getPathExtension(document.uri)
		let isHTMLFile = configuration.activeHTMLFileExtensions.includes(documentExtension)
		let isCSSFile = configuration.activeCSSFileExtensions.includes(documentExtension)

		if (!isHTMLFile && !isCSSFile) {
			return
		}

		let previousVersion = this.diagnosedVersionMap.get(document.uri)
		let isChanged = previousVersion !== undefined && document.version > previousVersion
		let sharedCSSFragments = configuration.enableGlobalEmbeddedCSS
		this.diagnosedVersionMap.set(document.uri, document.version)
		let pending = this.diagnostics.schedule(document)

		// Queue related documents in the same drain; repeated edits replace pending work.
		if (isChanged) {
			if (isHTMLFile && configuration.enableClassNameReferenceDiagnostic) {
				this.diagnoseMoreOfType(sharedCSSFragments ? 'any' : 'css', document.uri)
			}
			else if (isCSSFile && configuration.enableClassNameDefinitionDiagnostic) {
				this.diagnoseMoreOfType(sharedCSSFragments ? 'any' : 'html', document.uri)
			}
		}

		await pending
	}

	/** After a css file changed, you may need to re-diagnostic all html files. */
	private diagnoseMoreOfType(type: 'html' | 'css' | 'any', sourceURI: string) {
		for (let document of documents.all()) {
			let documentExtension = getPathExtension(document.uri)
			let isHTMLFile = configuration.activeHTMLFileExtensions.includes(documentExtension)
			let isCSSFile = configuration.activeCSSFileExtensions.includes(documentExtension)

			if (document.uri === sourceURI || type === 'html' && !isHTMLFile || type === 'css' && !isCSSFile) {
				continue
			}

			void this.diagnostics.schedule(document)
		}
	}
}


function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index])
}
