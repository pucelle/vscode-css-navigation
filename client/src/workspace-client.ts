/** Startup and shutdown operations required by a workspace language client. */
export interface ManagedWorkspaceClient {

	/** Resolve when providers have been registered. */
	start(): Promise<void>

	/** Stop the server and release the client's registrations. */
	dispose(timeout?: number): Promise<void>
}


/** Own one client while serializing restarts, including requests made during startup. */
export class WorkspaceClient<C extends ManagedWorkspaceClient> {

	/** Current client stays owned until its shutdown completes. */
	private current: {client: C, started: Promise<void>} | null = null

	/** Recoverable queue of lifecycle operations. */
	private tail: Promise<void> = Promise.resolve()

	/** Number of operations that have not finished. */
	private pending = 0

	/** Coalesce concurrent restart requests. */
	private restarting: Promise<void> | null = null

	/** Latest desired state, including changes during an awaited operation. */
	private wanted = false

	/** Create a new client after the previous instance is fully disposed. */
	private create: () => C

	/** Release resources owned by an individual client. */
	private release: (client: C) => void

	/** Report background startup and queue errors. */
	private reportError: (error: unknown) => void

	constructor(create: () => C, release: (client: C) => void, reportError: (error: unknown) => void) {
		this.create = create
		this.release = release
		this.reportError = reportError
	}

	/** Return the existing client synchronously, or start it when no shutdown is pending. */
	ensure(): C | null {
		this.wanted = true
		if (!this.current && this.pending === 0) {
			this.start()
		}

		return this.current?.client ?? null
	}

	/** Replace the current client once, even if several file events request a restart. */
	restart(): Promise<void> {
		this.wanted = true
		if (!this.restarting) {
			this.restarting = this.enqueue(async () => {
				await this.stopCurrent()
				if (this.wanted) {
					try {
						await this.start().started
					}
					catch (error) {
						this.wanted = false
						await this.stopCurrent()
						throw error
					}
				}
			}).finally(() => {
				this.restarting = null
			})
		}

		return this.restarting
	}

	/** Cancel a pending restart and await disposal of any in-flight startup. */
	stop(): Promise<void> {
		this.wanted = false
		return this.enqueue(() => this.stopCurrent())
	}

	/** Continue the queue after failures and honor an ensure request made during shutdown. */
	private enqueue(operation: () => Promise<void>): Promise<void> {
		this.pending++
		let task = this.tail.then(operation).finally(() => {
			this.pending--
			if (this.pending === 0 && this.wanted && !this.current) {
				this.start()
			}
		})

		this.tail = task.catch(() => {})
		return task
	}

	/** Register ownership before invoking asynchronous startup. */
	private start() {
		let client = this.create()
		let started = Promise.resolve().then(() => client.start())
		this.current = {client, started}
		let entry = this.current
		void started.catch(error => {
			this.reportError(error)
			if (this.current === entry && this.pending === 0) {
				this.wanted = false
				void this.enqueue(() => this.stopCurrent()).catch(this.reportError)
			}
		})
		return this.current
	}

	/** Await startup before disposing, because LanguageClient.stop rejects while starting. */
	private async stopCurrent() {
		let entry = this.current
		if (!entry) {
			return
		}

		try {
			await entry.started
		}
		catch {
			// Startup failure is reported by start(); disposal must still release resources.
		}

		try {
			await entry.client.dispose(5000)
		}
		finally {
			this.release(entry.client)
			if (this.current === entry) {
				this.current = null
			}
		}
	}
}
