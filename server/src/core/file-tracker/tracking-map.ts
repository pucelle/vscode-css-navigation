import {TextDocument} from 'vscode-languageserver-textdocument'
import {TwoWayListMap} from '../../utils'


interface FileTrackerItem {

	/** Related document, exist for only opened reason. */
	document: TextDocument | null

	/** Last version received from the editor. */
	version: number

	/** Cache revision, changed on edits or when switching between editor and disk. */
	revision: symbol

	/** Union of byte mask of `TrackReason`. */
	reason: TrackingReasonMask | 0

	/** Latest used time, use it only for imported reason. */
	latestUseTime: number

	/** Is document content fresh. */
	fresh: boolean
}

export enum TrackingReasonMask {

	/** Included in workspace and not been ignored. */
	Included = 1,

	/** As opened document. */
	Opened = 2,

	/** 
	 * As imported document.
	 * When been imported, or ancestrally imported by any included or opened.
	 */
	Imported = 4,

	/** 
	 * Force imported always.
	 * Use it when been imported by a html document.
	 */
	ForceImported = 8,
}


export class TrackingMap {

	private trackingMap: Map<string, FileTrackerItem> = new Map()

	/** URI <-> Imported URI. */
	private importMap: TwoWayListMap<string, string> = new TwoWayListMap()

	/** Whether all be fresh. */
	allFresh: boolean = false

	size(): number {
		return this.trackingMap.size
	}

	getURIs(): string[] {
		return [...this.trackingMap.keys()]
	}
	
	/** Walk all included and opened, or imported uris. */
	*walkActiveURIs(): Iterable<string> {
		for (const [uri, item] of this.trackingMap) {
			if (item.reason > 0) {
				yield uri
			}
		}
	}

	/** Walk imported only, or has no reason uris, which are also expired. */
	*walkInActiveAndExpiredURIs(beforeTimestamp: number): Iterable<string> {
		for (const [uri, item] of this.trackingMap) {
			if (item.reason === 0 && item.latestUseTime < beforeTimestamp) {
				yield uri
			}
		}
	}

	/** Get resolved import uris, and all their imported recursively. */
	resolveChainedImportedURIs(uris: string[]): Iterable<string> {
		let set: Set<string> = new Set()
		this.resolveChainedImportedCSSPathsBySet(uris, set)

		return set
	}

	private resolveChainedImportedCSSPathsBySet(uris: string[], set: Set<string>) {
		for (let uri of uris) {
			if (set.has(uri)) {
				continue
			}

			set.add(uri)

			let imported = this.importMap.getByLeft(uri)
			if (imported) {
				this.resolveChainedImportedCSSPathsBySet(imported, set)
			}
		}
	}
	
	has(uri: string): boolean {
		return this.trackingMap.has(uri)
	}

	isFresh(uri: string): boolean {
		let item = this.trackingMap.get(uri)
		if (!item) {
			return false
		}

		return item.fresh
	}

	/** Must ensure uri existing. */
	setFresh(uri: string, fresh: boolean) {
		this.trackingMap.get(uri)!.fresh = fresh
	}

	/** Must ensure uri existing. */
	getDocument(uri: string): TextDocument | null {
		return this.trackingMap.get(uri)!.document
	}

	/** Must ensure uri existing. */
	setUseTime(uri: string, time: number) {
		this.trackingMap.get(uri)!.latestUseTime = time
	}

	setAllFresh(fresh: boolean) {
		this.allFresh = fresh
	}

	getReason(uri: string): TrackingReasonMask | 0 | undefined {
		return this.trackingMap.get(uri)?.reason
	}

	/** Suggest to track both, then add import relationship. */
	setImported(imported: string[], from: string) {
		let changed = new Set(this.importMap.getByLeft(from))

		for (let uri of imported) {
			changed.add(uri)
		}

		this.importMap.replaceLeft(from, imported)

		for (let uri of changed) {
			this.checkImportedRecursively(uri)
		}
	}

	/** Validate after reason of `uri`, or ancestrally imported changed. */
	private checkImportedRecursively(uri: string, depth = 5) {
		let item = this.trackingMap.get(uri)
		if (!item) {
			return
		}

		// A imports B, B imports C
		// A gets Included, then B gets Imported, then C gets Imported

		if (this.isImportedAncestrally(uri)) {
			this.setReason(item, item.reason | TrackingReasonMask.Imported)
		}
		else {
			this.setReason(item, item.reason & ~TrackingReasonMask.Imported)
		}

		// Validate all imported reason to imported recursively.
		if (depth > 0) {
			let importURIs = this.importMap.getByLeft(uri)
			if (importURIs) {
				for (let importURI of importURIs) {
					this.checkImportedRecursively(importURI, depth - 1)
				}
			}
		}
	}

	/** Rebuild aggregate class indexes when a cached file enters or leaves the active set. */
	private setReason(item: FileTrackerItem, reason: TrackingReasonMask | 0) {
		if (Boolean(item.reason) !== Boolean(reason)) {
			this.allFresh = false
		}

		item.reason = reason
	}

	/** Test whether been imported, or ancestrally imported by any included or opened. */
	private isImportedAncestrally(uri: string, depth: number = 5): boolean {
		let item = this.trackingMap.get(uri)
		if (!item) {
			return false
		}

		let fromURIs = this.importMap.getByRight(uri)
		if (!fromURIs) {
			return false
		}

		if (depth === 0) {
			return false
		}

		for (let fromURI of fromURIs) {
			let fromItem = this.trackingMap.get(fromURI)!
			if (!fromItem) {
				continue
			}

			if (fromItem.reason & (TrackingReasonMask.Included | TrackingReasonMask.Opened)) {
				return true
			}

			if (this.isImportedAncestrally(fromURI, depth - 1)) {
				return true
			}
		}

		return false
	}

	delete(uri: string) {
		this.trackingMap.delete(uri)
		this.allFresh = false

		let importURIs = this.importMap.getByLeft(uri)
		this.importMap.deleteLeft(uri)
		this.importMap.deleteRight(uri)

		if (importURIs) {
			for (let importURI of importURIs) {
				this.checkImportedRecursively(importURI)
			}
		}
	}

	clear() {
		this.trackingMap.clear()
		this.importMap.clear()
		this.allFresh = false
	}

	/** Track a file or add another reason to keep it tracked. */
	trackByReason(uri: string, reason: TrackingReasonMask | 0) {
		let item = this.trackingMap.get(uri)

		if (item) {
			this.setReason(item, item.reason | reason)
		}
		else {
			item = {
				document: null,
				version: 0,
				revision: Symbol(),
				reason,
				latestUseTime: 0,
				fresh: false,
			}

			this.trackingMap.set(uri, item)
			this.allFresh = false
		}

		this.checkImportedRecursively(uri)
	}

	/** Track opened document. */
	trackByDocument(document: TextDocument) {
		let uri = document.uri
		let item = this.trackingMap.get(uri)

		if (item) {
			let fileChanged = !item.document || document.version !== item.version
			item.document = document
			item.version = document.version
			this.setReason(item, item.reason | TrackingReasonMask.Opened)

			if (fileChanged) {
				this.expire(uri)
			}

			this.checkImportedRecursively(uri)
		}
		else {
			item = {
				document,
				version: document.version,
				revision: Symbol(),
				reason: TrackingReasonMask.Opened,
				latestUseTime: 0,
				fresh: false,
			}

			this.trackingMap.set(uri, item)
			this.allFresh = false
		}
	}

	/** Remove a tracking reason and release the editor document when it closes. */
	removeReason(uri: string, reason: TrackingReasonMask) {
		let item = this.trackingMap.get(uri)
		if (!item) {
			return
		}

		this.setReason(item, item.reason & ~reason)

		if (reason & TrackingReasonMask.Opened && item.document) {
			item.document = null
		}

		this.checkImportedRecursively(uri)
	}

	/** Identify the content a pending update is allowed to mark fresh. */
	getRevision(uri: string): symbol | undefined {
		return this.trackingMap.get(uri)?.revision
	}

	/** Invalidate cached content and return whether it was previously fresh. */
	expire(uri: string): boolean {
		let item = this.trackingMap.get(uri)!
		let wasFresh = item.fresh
		item.revision = Symbol()
		item.fresh = false
		this.allFresh = false

		return wasFresh
	}
}
