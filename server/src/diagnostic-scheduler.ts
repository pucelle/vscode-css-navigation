import {Diagnostic} from 'vscode-languageserver'
import {TextDocument} from 'vscode-languageserver-textdocument'
import {Logger} from './core/logger'


/** Dependencies for diagnostic computation and publication. */
export interface DiagnosticSchedulerOptions {

	/** Get the latest open document; undefined means it was closed. */
	getDocument(uri: string): TextDocument | undefined

	/** Compute diagnostics for an immutable source snapshot. */
	diagnose(document: TextDocument): Promise<Diagnostic[] | null>

	/** Publish only results for the latest open version. */
	publish(document: TextDocument, diagnostics: Diagnostic[]): void | Promise<void>
}


/** Coalesce document and workspace diagnostic refreshes and discard stale results. */
export class DiagnosticScheduler {

	/** Latest requested snapshot per URI; repeated refreshes replace queued work. */
	private pending = new Map<string, {document: TextDocument, token: number}>()

	/** Request identities also distinguish close/reopen and same-version configuration changes. */
	private tokens = new Map<string, number>()

	/** Monotonic identity independent of document versions. */
	private nextToken = 0

	/** One shared drain prevents overlapping whole-workspace diagnostic passes. */
	private running: Promise<void> | null = null

	/** Application-specific document access and diagnostic services. */
	private options: DiagnosticSchedulerOptions

	constructor(options: DiagnosticSchedulerOptions) {
		this.options = options
	}

	/** Queue the latest immutable document snapshot and wait for queued work to finish. */
	schedule(document: TextDocument): Promise<void> {
		let snapshot = TextDocument.create(document.uri, document.languageId, document.version, document.getText())
		let token = ++this.nextToken
		this.tokens.set(document.uri, token)
		this.pending.set(document.uri, {document: snapshot, token})
		return this.run()
	}

	/** Invalidate in-flight work and remove queued diagnostics when a document closes. */
	close(uri: string) {
		this.tokens.delete(uri)
		this.pending.delete(uri)
	}

	/** Share the drain promise, including requests arriving as a drain finishes. */
	private run(): Promise<void> {
		if (!this.running) {
			this.running = Promise.resolve().then(() => this.drain()).finally(() => {
				this.running = null
				return this.pending.size > 0 ? this.run() : undefined
			})
		}

		return this.running
	}

	/** Process each URI once per pending snapshot and continue after an individual failure. */
	private async drain() {
		while (this.pending.size > 0) {
			let [uri, request] = this.pending.entries().next().value!
			this.pending.delete(uri)
			let {document, token} = request
			if (!this.isCurrent(document, token)) {
				continue
			}

			let timer = Logger.timeStart('diagnostic-of-' + uri)
			let published = false
			try {
				let diagnostics = await this.options.diagnose(document)
				if (this.isCurrent(document, token)) {
					await this.options.publish(document, diagnostics ?? [])
					published = true
				}
			}
			catch (error) {
				Logger.error(error)
			}
			finally {
				Logger.timeEnd(timer, published ? '1 file diagnosed' : null)
			}
		}
	}

	/** Check both the request generation and the live document version before publication. */
	private isCurrent(document: TextDocument, token: number): boolean {
		return this.tokens.get(document.uri) === token
			&& this.options.getDocument(document.uri)?.version === document.version
	}
}
