import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {IgnoreFileChange} from '../client/src/ignore-file-change'
import {WorkspaceClient} from '../client/src/workspace-client'


beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())


describe('Git-triggered ignore-file changes', () => {
	it('ignores unchanged rules, CRLF changes, comments, and checkout notifications', async () => {
		let content = 'dist/\nnode_modules/\n'
		let restart = vi.fn(async () => {})
		let report = vi.fn()
		let observer = new IgnoreFileChange(async () => content, restart, report)
		await Promise.resolve()
		content = '# checked out by Git\r\ndist/\r\nnode_modules/\r\n\r\n'
		for (let i = 0; i < 20; i++) {
			observer.notify()
		}
		await vi.advanceTimersByTimeAsync(250)

		expect(restart).not.toHaveBeenCalled()
		expect(report).not.toHaveBeenCalled()
		observer.dispose()
	})

	it('coalesces an atomic delete/create/change burst into one restart after startup finishes', async () => {
		let content: string | null = 'dist/'
		let completeStartup!: () => void
		let startup = new Promise<void>(resolve => { completeStartup = resolve })
		let clients: Array<{start: ReturnType<typeof vi.fn>, dispose: ReturnType<typeof vi.fn>}> = []
		let create = vi.fn(() => {
			let client = {start: vi.fn(async () => {}), dispose: vi.fn(async () => {})}
			clients.push(client)
			return client
		})
		let lifecycle = new WorkspaceClient(create, vi.fn(), vi.fn())
		let first = lifecycle.ensure()!
		first.start.mockImplementation(() => startup)
		let restart = vi.fn(() => lifecycle.restart())
		let observer = new IgnoreFileChange(async () => content, restart, vi.fn())
		await Promise.resolve()
		content = null
		observer.notify()
		content = 'dist/\ncoverage/'
		observer.notify()
		observer.notify()
		await vi.advanceTimersByTimeAsync(250)
		expect(first.dispose).not.toHaveBeenCalled()
		completeStartup()
		await vi.advanceTimersByTimeAsync(0)

		expect(restart).toHaveBeenCalledTimes(1)
		expect(first.dispose).toHaveBeenCalledTimes(1)
		expect(clients).toHaveLength(2)
		observer.notify()
		await vi.advanceTimersByTimeAsync(250)
		expect(restart).toHaveBeenCalledTimes(1)
		observer.dispose()
		await lifecycle.stop()
	})

	it('ignores transient delete/recreate events when the final contents are unchanged', async () => {
		let content: string | null = 'dist/'
		let restart = vi.fn(async () => {})
		let observer = new IgnoreFileChange(async () => content, restart, vi.fn())
		await Promise.resolve()
		content = null
		observer.notify()
		content = 'dist/'
		observer.notify()
		await vi.advanceTimersByTimeAsync(250)

		expect(restart).not.toHaveBeenCalled()
		observer.dispose()
	})

	it('does not restart after disposal, including when an asynchronous read is pending', async () => {
		let finishRead!: (content: string) => void
		let read = vi.fn().mockResolvedValueOnce('dist/').mockImplementationOnce(() => {
			return new Promise<string>(resolve => { finishRead = resolve })
		})
		let restart = vi.fn(async () => {})
		let observer = new IgnoreFileChange(read, restart, vi.fn())
		observer.notify()
		await vi.advanceTimersByTimeAsync(250)
		observer.dispose()
		finishRead('new-rules/')
		observer.notify()
		await vi.runAllTimersAsync()

		expect(restart).not.toHaveBeenCalled()
	})

	it('reports read errors and recovers on the next change notification', async () => {
		let error = new Error('read denied')
		let read = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('dist/')
		let restart = vi.fn(async () => {})
		let report = vi.fn()
		let observer = new IgnoreFileChange(read, restart, report)
		observer.notify()
		await vi.advanceTimersByTimeAsync(250)

		expect(report).toHaveBeenCalledWith(error)
		expect(restart).toHaveBeenCalledTimes(1)
		observer.dispose()
	})
})
