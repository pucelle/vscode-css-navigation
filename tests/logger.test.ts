import {afterEach, describe, expect, it, vi} from 'vitest'
import {Logger} from '../server/src/core/logger'


afterEach(() => {
	vi.restoreAllMocks()
	Logger.pipeTo({console} as any)
})


describe('diagnostic timing and error logging', () => {
	it('times overlapping operations with the same name independently', () => {
		let output = {log: vi.fn(), info: vi.fn(), error: vi.fn()}
		Logger.pipeTo({console: output} as any)
		let hrtime = vi.spyOn(process, 'hrtime')
		hrtime.mockReturnValueOnce([1, 0]).mockReturnValueOnce([2, 0])
		let first = Logger.timeStart('diagnostic-of-same-uri')
		let second = Logger.timeStart('diagnostic-of-same-uri')
		hrtime.mockReturnValueOnce([3, 0]).mockReturnValueOnce([4, 0])
		Logger.timeEnd(second, 'second run')
		Logger.timeEnd(first, 'first run')

		expect(output.log.mock.calls[0][0]).toContain('second run in 1000 ms')
		expect(output.log.mock.calls[1][0]).toContain('first run in 3000 ms')
		expect(output.info).not.toHaveBeenCalled()
	})

	it('retains stack traces on the error channel', () => {
		let output = {log: vi.fn(), info: vi.fn(), error: vi.fn()}
		Logger.pipeTo({console: output} as any)
		let error = new Error('malformed SCSS')
		Logger.error(error)

		expect(output.error.mock.calls[0][0]).toContain(error.stack)
		expect(output.info).not.toHaveBeenCalled()
	})
})
