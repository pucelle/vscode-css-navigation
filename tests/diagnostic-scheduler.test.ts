import {afterEach, describe, expect, it, vi} from 'vitest'
import {TextDocument} from '../server/node_modules/vscode-languageserver-textdocument'
import {DiagnosticScheduler} from '../server/src/diagnostic-scheduler'
import {Logger} from '../server/src/core/logger'


/** Gate asynchronous diagnostics at a known point without relying on elapsed time. */
function deferred<T>() {
	let resolve!: (value: T) => void
	let promise = new Promise<T>(done => { resolve = done })
	return {promise, resolve}
}


/** Create a scheduler with observable publications and a real open-document registry. */
function prepare(diagnose: (document: TextDocument) => Promise<any[] | null>) {
	let documents = new Map<string, TextDocument>()
	let publish = vi.fn()
	let scheduler = new DiagnosticScheduler({getDocument: uri => documents.get(uri), diagnose, publish})

	let change = (version: number, uri = 'file:///workspace/grading.ts') => {
		let document = TextDocument.create(uri, 'typescript', version, 'version ' + version)
		documents.set(uri, document)
		return document
	}

	return {documents, publish, scheduler, change}
}


afterEach(() => vi.restoreAllMocks())


describe('overlapping diagnostics', () => {
	it('coalesces intermediate versions and publishes only the newest result', async () => {
		let first = deferred<any[]>()
		let entered = deferred<void>()
		let diagnose = vi.fn(async (document: TextDocument) => {
			if (document.version === 1) {
				entered.resolve()
				return first.promise
			}
			return [{message: document.getText()}]
		})
		let {scheduler, change, publish} = prepare(diagnose)
		let running = scheduler.schedule(change(1))
		await entered.promise
		void scheduler.schedule(change(2))
		void scheduler.schedule(change(3))
		first.resolve([{message: 'obsolete'}])
		await running

		expect(diagnose.mock.calls.map(([document]) => document.version)).toEqual([1, 3])
		expect(publish).toHaveBeenCalledTimes(1)
		expect(publish.mock.calls[0][0].version).toBe(3)
		expect(publish.mock.calls[0][1]).toEqual([{message: 'version 3'}])
	})

	it('keeps in-flight snapshots immutable when VS Code updates a document in place', async () => {
		let gate = deferred<any[]>()
		let entered = deferred<void>()
		let firstSnapshot: TextDocument | undefined
		let {scheduler, change, documents, publish} = prepare(async document => {
			if (document.version === 1) {
				firstSnapshot = document
				entered.resolve()
				return gate.promise
			}
			return []
		})
		let document = change(1)
		let running = scheduler.schedule(document)
		await entered.promise
		TextDocument.update(document, [{text: 'updated'}], 2)
		documents.set(document.uri, document)
		void scheduler.schedule(document)
		gate.resolve([])
		await running

		expect(firstSnapshot!.version).toBe(1)
		expect(firstSnapshot!.getText()).toBe('version 1')
		expect(publish.mock.calls.map(([snapshot]) => snapshot.version)).toEqual([2])
	})

	it('invalidates results on close and on reopening the same URI with the same version', async () => {
		let gate = deferred<any[]>()
		let entered = deferred<void>()
		let diagnose = vi.fn(async () => {
			if (diagnose.mock.calls.length === 1) {
				entered.resolve()
				return gate.promise
			}
			return [{message: 'reopened'}]
		})
		let {scheduler, change, documents, publish} = prepare(diagnose)
		let document = change(1)
		let running = scheduler.schedule(document)
		await entered.promise
		documents.delete(document.uri)
		scheduler.close(document.uri)
		void scheduler.schedule(change(1))
		gate.resolve([{message: 'closed'}])
		await running

		expect(publish).toHaveBeenCalledTimes(1)
		expect(publish.mock.calls[0][1]).toEqual([{message: 'reopened'}])
	})

	it('does not publish after a document is closed', async () => {
		let gate = deferred<any[]>()
		let entered = deferred<void>()
		let {scheduler, change, documents, publish} = prepare(async () => {
			entered.resolve()
			return gate.promise
		})
		let document = change(1)
		let running = scheduler.schedule(document)
		await entered.promise
		documents.delete(document.uri)
		scheduler.close(document.uri)
		gate.resolve([])
		await running

		expect(publish).not.toHaveBeenCalled()
	})

	it('coalesces workspace/configuration refreshes and supersedes the same document version', async () => {
		let gate = deferred<any[]>()
		let entered = deferred<void>()
		let diagnose = vi.fn(async () => {
			if (diagnose.mock.calls.length === 1) {
				entered.resolve()
				return gate.promise
			}
			return null
		})
		let {scheduler, change, publish} = prepare(diagnose)
		let first = change(1)
		let second = change(1, 'file:///workspace/other.ts')
		let running = scheduler.schedule(first)
		await entered.promise
		for (let i = 0; i < 10; i++) {
			void scheduler.schedule(first)
			void scheduler.schedule(second)
		}
		gate.resolve([{message: 'before config change'}])
		await running

		expect(diagnose).toHaveBeenCalledTimes(3)
		expect(publish.mock.calls.map(([document]) => document.uri)).toEqual([first.uri, second.uri])
		expect(publish.mock.calls.map(([, diagnostics]) => diagnostics)).toEqual([[], []])
	})

	it('releases timers and continues the queue after diagnostic failure', async () => {
		let error = new Error('diagnostic failure')
		let report = vi.spyOn(Logger, 'error').mockImplementation(() => {})
		let finish = vi.spyOn(Logger, 'timeEnd')
		let diagnose = vi.fn().mockRejectedValueOnce(error).mockResolvedValue([])
		let {scheduler, change, publish} = prepare(diagnose)
		await scheduler.schedule(change(1))
		await scheduler.schedule(change(2))

		expect(report).toHaveBeenCalledWith(error)
		expect(finish).toHaveBeenCalledTimes(2)
		expect(publish).toHaveBeenCalledTimes(1)
	})
})
