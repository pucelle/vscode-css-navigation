import {describe, expect, it, vi} from 'vitest'
import {WorkspaceClient} from '../client/src/workspace-client'


/** Control startup/shutdown completion to reproduce lifecycle races deterministically. */
function deferred() {
	let resolve!: () => void
	let promise = new Promise<void>(done => { resolve = done })
	return {promise, resolve}
}


/** Observe every client instance and the resources disposed with it. */
function prepare() {
	let clients: Array<{start: ReturnType<typeof vi.fn>, dispose: ReturnType<typeof vi.fn>}> = []
	let create = vi.fn(() => {
		let client = {start: vi.fn(async () => {}), dispose: vi.fn(async () => {})}
		clients.push(client)
		return client
	})
	let release = vi.fn()
	let report = vi.fn()
	let lifecycle = new WorkspaceClient(create, release, report)
	return {clients, create, release, report, lifecycle}
}


describe('workspace client lifecycle', () => {
	it('waits for startup before disposing and coalesces concurrent Git-triggered restarts', async () => {
		let {lifecycle, clients, create, release} = prepare()
		let starting = deferred()
		let stopping = deferred()
		let first = lifecycle.ensure()!
		first.start.mockImplementation(() => starting.promise)
		first.dispose.mockImplementation(() => stopping.promise)
		let restarts = [lifecycle.restart(), lifecycle.restart(), lifecycle.restart()]
		await Promise.resolve()
		expect(first.dispose).not.toHaveBeenCalled()
		expect(lifecycle.ensure()).toBe(first)
		starting.resolve()
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledTimes(1))
		expect(create).toHaveBeenCalledTimes(1)
		stopping.resolve()
		await Promise.all(restarts)

		expect(create).toHaveBeenCalledTimes(2)
		expect(release).toHaveBeenCalledExactlyOnceWith(first)
		expect(lifecycle.ensure()).toBe(clients[1])
		await lifecycle.stop()
	})

	it('does not revive a workspace stopped while its restart is waiting for startup', async () => {
		let {lifecycle, create} = prepare()
		let starting = deferred()
		let first = lifecycle.ensure()!
		first.start.mockImplementation(() => starting.promise)
		let restarting = lifecycle.restart()
		let stopping = lifecycle.stop()
		starting.resolve()
		await Promise.all([restarting, stopping])

		expect(first.dispose).toHaveBeenCalledTimes(1)
		expect(create).toHaveBeenCalledTimes(1)
	})

	it('does not let editor events create another client before disposal finishes', async () => {
		let {lifecycle, create} = prepare()
		let first = lifecycle.ensure()!
		let disposed = deferred()
		first.dispose.mockImplementation(() => disposed.promise)
		let stopping = lifecycle.stop()
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalled())
		expect(lifecycle.ensure()).toBe(first)
		expect(create).toHaveBeenCalledTimes(1)
		disposed.resolve()
		await stopping

		expect(create).toHaveBeenCalledTimes(2)
		await lifecycle.stop()
	})

	it('recovers after a failed restart and always releases old resources', async () => {
		let {lifecycle, create, release, report} = prepare()
		let first = lifecycle.ensure()!
		let error = new Error('shutdown failed')
		first.dispose.mockRejectedValueOnce(error)
		await expect(lifecycle.restart()).rejects.toThrow('shutdown failed')
		expect(release).toHaveBeenCalledWith(first)
		await lifecycle.restart()

		expect(create.mock.calls.length).toBeGreaterThanOrEqual(2)
		expect(report).not.toHaveBeenCalled()
		await lifecycle.stop()
	})

	it('cleans up failed background startup and permits a later explicit retry', async () => {
		let {lifecycle, create, release, report} = prepare()
		let first = lifecycle.ensure()!
		let error = new Error('startup failed')
		first.start.mockRejectedValueOnce(error)
		await vi.waitFor(() => expect(release).toHaveBeenCalledWith(first))
		expect(report).toHaveBeenCalledWith(error)
		expect(create).toHaveBeenCalledTimes(1)
		lifecycle.ensure()
		expect(create).toHaveBeenCalledTimes(2)
		await lifecycle.stop()
	})
})
