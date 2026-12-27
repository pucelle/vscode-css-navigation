import {SymbolInformation, LocationLink, Hover, Location, TextDocuments, RemoteWindow} from 'vscode-languageserver'
import {TextDocument} from 'vscode-languageserver-textdocument'
import {FileTracker, FileTrackerOptions, Logger} from '../../core'
import {Part, PartConvertor, PartType} from '../parts'
import {BaseService} from './base-service'
import {CompletionLabel} from './types'
import {findMaximum} from '../../utils/list'
import {URI} from 'vscode-uri'


export interface PartDocumentMatch {
	part: Part
	document: TextDocument
}


/** Gives HTML/CSS service for multiple files. */
export abstract class BaseServiceMap<S extends BaseService> extends FileTracker {
	
	readonly config: Configuration

	/** HTML or CSS Service map by uri. */
	protected serviceMap: Map<string, S> = new Map()

	/** Definition counts across available services. */
	protected definedClassNamesSet = new Map<string, number>()

	/** The timestamp when last time using service. */
	protected timestamp: number = 0

	constructor(
		documents: TextDocuments<TextDocument>,
		window: RemoteWindow,
		options: FileTrackerOptions,
		config: Configuration
	) {
		super(documents, window, options)
		this.config = config
	}

	/** Update timestamp. */
	updateTimestamp(time: number) {
		this.timestamp = time
	}

	protected override onFileExpired(uri: string) {
		this.serviceMap.delete(uri)
	}

	protected override onFileUntracked(uri: string) {
		this.serviceMap.delete(uri)
	}

	protected override onReleaseResources() {
		this.serviceMap.clear()
		this.definedClassNamesSet.clear()
	}

	/** Resolve imports before publishing a service for the current revision. */
	protected override async parseDocument(uri: string, document: TextDocument, revision: symbol) {
		let service: S
		try {
			service = this.createService(document)
		}
		catch (err) {
			Logger.error(`Failed to parse ${uri}, please contact me on github`)
			Logger.error(err)
			return
		}

		let imports = this.shouldTrackImports() ? await service.getImportedCSSURIs() : null
		if (this.trackingMap.getRevision(uri) !== revision) {
			return
		}

		this.serviceMap.set(uri, service)
		if (imports) {
			this.updateImports(uri, imports)
		}
	}

	/** HTML imports are optional, stylesheet imports are always tracked. */
	protected shouldTrackImports(): boolean {
		return true
	}

	/** Update import relationships only for a snapshot that is still current. */
	protected abstract updateImports(uri: string, imports: string[]): void

	protected *walkAvailableServices(): IterableIterator<S> {
		for (let uri of this.trackingMap.walkActiveURIs()) {
			if (this.serviceMap.has(uri)) {
				this.trackingMap.setUseTime(uri, this.timestamp)
				yield this.serviceMap.get(uri)!
			}
		}
	}

	/** 
	 * Get CSS service by uri after becoming fresh.
	 * Get undefined if not in cache.
	 */
	async getFreshly(uri: string): Promise<S | undefined> {
		await this.uriBeFresh(uri)
		if (!this.trackingMap.has(uri)) {
			return undefined
		}

		this.trackingMap.setUseTime(uri, this.timestamp)

		return this.serviceMap.get(uri)
	}

	/** Force get a service by document, create it and cache as opened document. */
	async forceGetServiceByDocument(document: TextDocument): Promise<S | undefined> {
		let uri = document.uri

		if (!this.trackingMap.has(uri)) {
			// A diagnostic or CodeLens request can outlive the editor it started in.
			let opened = this.documents.get(uri)
			if (!opened || opened.version !== document.version) {
				return undefined
			}

			this.trackOpenedDocument(opened)
		}

		return this.getFreshly(uri)
	}

	/** Force get a service by uri, create it but not cache. */
	async forceGetServiceByURI(uri: string): Promise<S | undefined> {

		// Cache it in map.
		if (!this.trackingMap.has(uri)) {
			this.trackMoreURI(uri)
		}

		// Already included.
		return this.getFreshly(uri)
	}

	/** Parse document to CSS service. */
	protected abstract createService(document: TextDocument): S

	async findDefinitions(
		matchPart: Part,
		fromPart: Part,
		fromDocument: TextDocument,
		contextMatchParts: readonly Part[] = []
	): Promise<LocationLink[]> {
		await this.beFresh()
		return this.findDefinitionsFromServices([...this.walkAvailableServices()], matchPart, fromPart, fromDocument, contextMatchParts)
	}

	/** Collect raw definition matches across services, choose globally, then build locations. */
	findDefinitionsFromServices(
		services: readonly BaseService[],
		matchPart: Part,
		fromPart: Part,
		fromDocument: TextDocument,
		contextMatchParts: readonly Part[] = []
	): LocationLink[] {
		let normal: {service: BaseService, part: Part}[] = []
		let contextual: {service: BaseService, part: Part}[] = []

		for (let service of services) {
			let matches = service.findDefinitionMatchParts(matchPart, contextMatchParts)
			normal.push(...matches.normal.map(part => ({service, part})))
			contextual.push(...matches.contextual.map(part => ({service, part})))
		}

		return (contextual.length > 0 ? contextual : normal).map(({service, part}) => {
			return PartConvertor.toLocationLink(part, service.document, fromPart, fromDocument)
		})
	}
	
	async findSymbols(query: string): Promise<SymbolInformation[]> {
		await this.beFresh()

		let symbols: SymbolInformation[] = []

		for (let service of this.walkAvailableServices()) {
			symbols.push(...service.findSymbols(query))
		}

		return symbols
	}

	async getCompletionLabels(matchPart: Part, fromPart: Part, maxHoverStylePropertyCount: number): Promise<Map<string, CompletionLabel | null>> {
		await this.beFresh()

		let labelMap: Map<string, CompletionLabel | null> = new Map()

		for (let service of this.walkAvailableServices()) {
			for (const [label, item] of service.getCompletionLabels(matchPart, fromPart, maxHoverStylePropertyCount)) {
				labelMap.set(label, item)
			}
		}

		return labelMap
	}

	/** 
	 * Find completion labels match part.
	 * The difference with `getCompletionItems` is that
	 * `matchPart` is a definition part,
	 * but current parts are a reference type of parts.
	 */
	async getReferencedCompletionLabels(fromPart: Part): Promise<Map<string, CompletionLabel | null>> {
		await this.beFresh()

		let labelMap: Map<string, CompletionLabel | null> = new Map()

		for (let service of this.walkAvailableServices()) {
			for (const [label, detail] of service.getReferencedCompletionLabels(fromPart)) {
				labelMap.set(label, detail)
			}
		}

		return labelMap
	}

	async findReferences(
		defMatchPart: Part,
		fromPart: Part,
		contextMatchParts: readonly Part[] = []
	): Promise<Location[]> {
		await this.beFresh()
		return this.findReferencesFromServices([...this.walkAvailableServices()], defMatchPart, fromPart, contextMatchParts)
	}

	/** Collect raw reference matches across services, choose globally, then build locations. */
	findReferencesFromServices(
		services: readonly BaseService[],
		defMatchPart: Part,
		fromPart: Part,
		contextMatchParts: readonly Part[] = []
	): Location[] {
		let normal: {service: BaseService, part: Part}[] = []
		let contextual: {service: BaseService, part: Part}[] = []

		for (let service of services) {
			let matches = service.findReferenceMatchParts(defMatchPart, fromPart, contextMatchParts)
			normal.push(...matches.normal.map(part => ({service, part})))
			contextual.push(...matches.contextual.map(part => ({service, part})))
		}

		return (contextual.length > 0 ? contextual : normal).map(({service, part}) => {
			return PartConvertor.toLocation(part, service.document)
		})
	}

	/** Collect suffix selectors whose expanded names can inherit a parent rename. */
	async getRenameNestingMatches(type: PartType): Promise<PartDocumentMatch[]> {
		await this.beFresh()
		let matches: PartDocumentMatch[] = []

		for (let service of this.walkAvailableServices()) {
			if (this.isRenameExcludedURI(service.document.uri)) {
				continue
			}

			for (let part of service.getPartsByType(type)) {
				if (part.isSelectorDetailedType() && part.rawText.startsWith('&') && part.rawText !== '&') {
					matches.push({part, document: service.document})
				}
			}
		}

		return matches
	}

	/** Find every exact selector/reference match for rename, without contextual narrowing. */
	async findRenameMatches(defMatchPart: Part, fromPart: Part): Promise<PartDocumentMatch[]> {
		await this.beFresh()
		return this.findRenameMatchesFromServices([...this.walkAvailableServices()], defMatchPart, fromPart)
	}

	protected findRenameMatchesFromServices(services: readonly BaseService[], defMatchPart: Part, fromPart: Part): PartDocumentMatch[] {
		let matches: PartDocumentMatch[] = []

		for (let service of services) {
			let result = service.findReferenceMatchParts(defMatchPart, fromPart)
			matches.push(...result.normal.map(part => ({part, document: service.document})))
		}

		return matches
	}

	/** Whether a URI is explicitly excluded from rename. Always-include does not override this. */
	isRenameExcludedURI(uri: string): boolean {
		let parsed = URI.parse(uri)
		return parsed.scheme !== 'file' || this.test.matchesExcludePath(parsed.fsPath)
	}

	async findHover(
		matchPart: Part,
		fromPart: Part,
		fromDocument: TextDocument,
		maxStylePropertyCount: number,
		contextMatchParts: readonly Part[] = []
	): Promise<Hover | null> {
		await this.beFresh()
		return this.findHoverFromServices([...this.walkAvailableServices()], matchPart, fromPart, fromDocument, maxStylePropertyCount, contextMatchParts)
	}

	/** Collect definition matches globally, prefer contextual ones, then build Quick Info. */
	findHoverFromServices(
		services: readonly BaseService[],
		matchPart: Part,
		fromPart: Part,
		fromDocument: TextDocument,
		maxStylePropertyCount: number,
		contextMatchParts: readonly Part[] = []
	): Hover | null {
		let normal: {service: BaseService, part: Part}[] = []
		let contextual: {service: BaseService, part: Part}[] = []

		for (let service of services) {
			let matches = service.findDefinitionMatchParts(matchPart, contextMatchParts)
			normal.push(...matches.normal.map(part => ({service, part})))
			contextual.push(...matches.contextual.map(part => ({service, part})))
		}

		let matches = contextual.length > 0 ? contextual : normal

		let match = findMaximum(matches, ({part}) =>
			part.isSelectorDetailedType() ? part.priority : -Infinity
		) ?? matches[0];

		return match?.service.makeHover(match.part, fromPart, fromDocument, maxStylePropertyCount) ?? null
	}

	/** Find all css variable values. */
	async getCSSVariables(names: Set<string>): Promise<Map<string, string>> {
		await this.beFresh()

		let map: Map<string, string> = new Map()

		for (let service of this.walkAvailableServices()) {
			for (const [name, value] of service.getCSSVariables(names)) {
				map.set(name, value)
			}
		}

		return map
	}
}
