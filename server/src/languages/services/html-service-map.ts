import {HTMLService} from './html-service'
import {TextDocument} from 'vscode-languageserver-textdocument'
import {BaseServiceMap} from './base-service-map'
import {TwoWayListMap} from '../../utils'
import {FileTrackerOptions, TrackingReasonMask} from '../../core'
import {CSSServiceMap} from './css-service-map'
import {RemoteWindow, TextDocuments} from 'vscode-languageserver'


export class HTMLServiceMap extends BaseServiceMap<HTMLService> {

	protected identifier = 'html'
	protected cssServiceMap!: CSSServiceMap

	/** All the referenced class names and their count of whole service. */
	protected referencedClassNamesSet: Map<string, number> = new Map()

	/** URI <-> CSS Imported URI. */
	private cssImportMap: TwoWayListMap<string, string> = new TwoWayListMap()

	constructor(
		documents: TextDocuments<TextDocument>,
		window: RemoteWindow,
		options: FileTrackerOptions,
		config: Configuration
	) {
		super(documents, window, options, config)
	}

	bindCSSServiceMap(cssServiceMap: CSSServiceMap) {
		this.cssServiceMap = cssServiceMap
	}

	/** Release the styles owned by a removed HTML file. */
	protected override onFileUntracked(uri: string) {
		super.onFileUntracked(uri)
		this.updateImports(uri, [])
	}

	protected override onReleaseResources() {
		super.onReleaseResources()
		this.referencedClassNamesSet.clear()

		// Drop only the HTML ownership. Workspace and open files remain tracked.
		for (let uri of this.cssImportMap.rightKeys()) {
			this.cssServiceMap.trackingMap.removeReason(uri, TrackingReasonMask.ForceImported)
		}
		this.cssImportMap.clear()
	}

	protected override onAfterUpdated() {

		// Make definition class name set.
		this.definedClassNamesSet.clear()
			
		for (let service of this.walkAvailableServices()) {
			for (const [className, count] of service.getDefinedClassNames()) {
				this.definedClassNamesSet.set(className, (this.definedClassNamesSet.get(className) ?? 0) + count)
			}
		}

		this.referencedClassNamesSet.clear()

		for (let service of this.walkAvailableServices()) {
			for (const [className, count] of service.getReferencedClassNamesSet()) {
				this.referencedClassNamesSet.set(className, (this.referencedClassNamesSet.get(className) ?? 0) + count)
			}
		}
	}

	/** Test whether defined class name existing. */
	hasDefinedClassName(className: string): boolean {
		return this.definedClassNamesSet.has(className)
	}

	/** Test whether referenced class name existing. */
	hasReferencedClassName(className: string): boolean {
		return this.referencedClassNamesSet.has(className)
	}

	/** Get defined class name count. */
	getDefinedClassName(className: string): number {
		return this.definedClassNamesSet.get(className) ?? 0
	}

	/** Get referenced class name count. */
	getReferencedClassNameCount(className: string): number {
		return this.referencedClassNamesSet.get(className) ?? 0
	}
	
	protected createService(document: TextDocument) {
		return new HTMLService(document, this.config)
	}

	/** Only globally shared HTML styles need persistent imports. */
	protected override shouldTrackImports() {
		return this.config.enableGlobalEmbeddedCSS
	}

	/** Release stylesheets removed by an edit once no HTML document imports them. */
	protected override updateImports(uri: string, importURIs: string[]) {
		let oldImportURIs = this.cssImportMap.getByLeft(uri) ?? []

		for (let importURI of importURIs) {
			this.cssServiceMap.trackMoreURI(importURI, TrackingReasonMask.ForceImported)
		}

		this.cssImportMap.replaceLeft(uri, importURIs)
		for (let importURI of oldImportURIs) {
			if (!this.cssImportMap.hasRight(importURI)) {
				this.cssServiceMap.trackingMap.removeReason(importURI, TrackingReasonMask.ForceImported)
			}
		}
	}
}
