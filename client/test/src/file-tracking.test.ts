import * as fs from 'fs'
import * as vscode from 'vscode'
import * as assert from 'assert'
import {sleep, getFixtureFileUri, prepare, searchSymbolNames as gs, searchWorkspaceSymbolNames} from './helper'


describe('Test CSS File Tracking', () => {
	before(prepare)
	const scssURI = getFixtureFileUri('css/test.scss')

	it('Should refresh workspace symbols after an unsaved edit in node_modules', async () => {
		let uri = getFixtureFileUri('node_modules/test-module/editor-tracking.scss')
		assert.deepStrictEqual(await getDependencySymbols(), [])

		let document = await vscode.workspace.openTextDocument(uri)
		let original = document.getText()

		try {
			assert.deepStrictEqual(await getDependencySymbols(), ['.node-module-editor-tracking-before'])
			let edit = new vscode.WorkspaceEdit()
			edit.replace(uri, document.lineAt(0).range, '.node-module-editor-tracking-after {}')
			assert.ok(await vscode.workspace.applyEdit(edit))
			assert.ok(document.isDirty)
			assert.deepStrictEqual(await getDependencySymbols(), ['.node-module-editor-tracking-after'])
		}
		finally {
			if (document.isDirty) {
				let edit = new vscode.WorkspaceEdit()
				let documentRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length))
				edit.replace(uri, documentRange, original)
				await vscode.workspace.applyEdit(edit)
				await document.save()
			}
		}
	})

	for (let [location, relativePath, prefix] of [
		['node_modules', 'node_modules/test-module/disk-tracking.scss', 'node-module-disk-tracking'],
		['a configured ignored directory', 'watcher-ignored/disk-tracking.scss', 'ignored-directory-disk-tracking'],
	]) {
		it(`Should refresh a closed stylesheet edited on disk in ${location}`, async () => {
			let uri = getFixtureFileUri(relativePath)
			let original = fs.readFileSync(uri.fsPath, 'utf8')
			let assertClosed = () => {
				assert.ok(!vscode.workspace.textDocuments.some(document => document.uri.toString() === uri.toString()))
			}

			assertClosed()
			await waitForDiskTrackingSymbol(prefix, `.${prefix}-before`)
			try {
				fs.writeFileSync(uri.fsPath, `.${prefix}-after-external-write {}\n`, 'utf8')
				await waitForDiskTrackingSymbol(prefix, `.${prefix}-after-external-write`)
				assertClosed()
			}
			finally {
				fs.writeFileSync(uri.fsPath, original, 'utf8')
			}
		})
	}

	it.skip('Should track CSS code changes come from vscode', async () => {
		const cssDocument = await vscode.workspace.openTextDocument(scssURI)
		const cssEditor = await vscode.window.showTextDocument(cssDocument)
		const insertedText = '\n.class-insert-from-vscode{color: red;}\n'
		await cssEditor.edit(edit => {
			edit.insert(cssDocument.positionAt(0), insertedText)
		})
		await sleep(1000)
		try {
			assert.deepStrictEqual(await gs(['class="', 'class-insert-from-vscode', '"']), ['.class-insert-from-vscode'])
		}
		finally {
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor')
		}
	})

	it.skip('Should track CSS file changes on disk', async () => {
		const insertedText = '\n.class-insert-from-disk{color: red;}\n'
		const rawText = fs.readFileSync(scssURI.fsPath, 'utf8')
		const text = rawText + insertedText
		fs.writeFileSync(scssURI.fsPath, text, 'utf8')
		await sleep(1000)
		try {
			assert.deepStrictEqual(await gs(['class="', 'class-insert-from-disk', '"']), ['.class-insert-from-disk'])
		}
		finally {
			fs.writeFileSync(scssURI.fsPath, rawText, 'utf8')
		}
	})

	it.skip('Should track CSS file removal and creation on disk', async () => {
		const scssText = fs.readFileSync(scssURI.fsPath, 'utf8')
		fs.unlinkSync(scssURI.fsPath)
		await sleep(1000)

		try {
			assert.deepStrictEqual(await gs(['<', 'html', '>']), [])
		}
		finally {
			fs.writeFileSync(scssURI.fsPath, scssText, 'utf8')
		}

		await sleep(1000)
		assert.deepStrictEqual(await gs(['<', 'html', '>']), ['html'])
	})
})


/** Filter workspace symbols from other providers. */
async function getDependencySymbols() {
	let names = await searchWorkspaceSymbolNames('node-module-editor-tracking')
	return names.filter(name => name.startsWith('.node-module-editor-tracking-'))
}


/** Wait for the workspace index to replace the old symbol with the on-disk one. */
async function waitForDiskTrackingSymbol(prefix: string, expected: string) {
	let deadline = Date.now() + 5000
	let symbols: string[]
	do {
		let names = await searchWorkspaceSymbolNames(prefix)
		symbols = names.filter(name => name.startsWith(`.${prefix}-`))
		if (symbols.length === 1 && symbols[0] === expected) {
			return
		}
		await sleep(100)
	} while (Date.now() < deadline)

	assert.deepStrictEqual(symbols, [expected])
}
