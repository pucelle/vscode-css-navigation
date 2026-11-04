/** Debounce ignore-file notifications and compare effective rules before restarting. */
export class IgnoreFileChange {

	/** Last observed rules, initialized before processing notifications. */
	private rules: Promise<string | undefined>

	/** Timer for a burst of Git checkout/create/delete/change events. */
	private timer: ReturnType<typeof setTimeout> | null = null

	/** Serialize reads and restarts so slower reads cannot overwrite newer rules. */
	private checking: Promise<void> = Promise.resolve()

	/** Prevent late reads from restarting a removed workspace. */
	private disposed = false

	/** Read the file, returning null when it does not exist. */
	private read: () => Promise<string | null>

	/** Request a serialized workspace restart for changed rules. */
	private changed: () => Promise<void>

	/** Report read/restart failures without an unhandled promise rejection. */
	private reportError: (error: unknown) => void

	/** Quiet period after the latest notification. */
	private delay: number

	constructor(
		read: () => Promise<string | null>,
		changed: () => Promise<void>,
		reportError: (error: unknown) => void,
		delay = 250
	) {
		this.read = read
		this.changed = changed
		this.reportError = reportError
		this.delay = delay
		this.rules = this.readRules().catch(error => {
			reportError(error)
			return undefined
		})
	}

	/** Schedule one content check after a burst of filesystem notifications. */
	notify() {
		if (this.disposed) {
			return
		}

		if (this.timer) {
			clearTimeout(this.timer)
		}

		this.timer = setTimeout(() => {
			this.timer = null
			this.checking = this.checking.then(() => this.check()).catch(this.reportError)
		}, this.delay)
	}

	/** Cancel queued work and make already-running reads harmless. */
	dispose() {
		this.disposed = true
		if (this.timer) {
			clearTimeout(this.timer)
			this.timer = null
		}
	}

	/** Only changed effective rules require rebuilding the tracked workspace. */
	private async check() {
		if (this.disposed) {
			return
		}

		let previous = await this.rules
		let next = await this.readRules()
		if (!this.disposed && next !== previous) {
			this.rules = Promise.resolve(next)
			await this.changed()
		}
	}

	/** Match the rule lines used by the server's ignore-file parser. */
	private async readRules(): Promise<string> {
		let content = await this.read()
		return (content ?? '').split(/\r?\n/).filter(line => !/^#|^$/.test(line.trim())).join('\n')
	}
}
