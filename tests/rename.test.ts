import {describe, expect, it} from 'vitest'
import {TextDocument} from '../server/node_modules/vscode-languageserver-textdocument'
import {CSSService, HTMLService, PartConvertor} from '../server/src/languages'
import {CSSServiceMap} from '../server/src/languages/services/css-service-map'
import {HTMLServiceMap} from '../server/src/languages/services/html-service-map'
import {TrackingTest} from '../server/src/core/file-tracker/tracking-test'
import {buildRenameWorkspaceEdit, prepareRename, rename as renameSelector} from '../server/src/rename'


const CONFIGURATION = {
	enableClassNameDefinitionDiagnostic: false,
	enableClassNameReferenceDiagnostic: false,
} as any


function applyChanges(document: TextDocument, edits: {range: {start: any, end: any}, newText: string}[]): string {
	let text = document.getText()
	let offsetEdits = edits.map(edit => ({
		start: document.offsetAt(edit.range.start),
		end: document.offsetAt(edit.range.end),
		newText: edit.newText,
	})).sort((a, b) => b.start - a.start)

	for (let edit of offsetEdits) {
		text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end)
	}

	return text
}


describe('class and id rename', () => {
	it.each(['scss', 'html', 'ts'])('renames parent-derived classes from %s without changing suffix syntax', async language => {
		let config = {
			...CONFIGURATION,
			activeHTMLFileExtensions: ['html', 'ts', 'js'],
			activeCSSFileExtensions: ['scss', 'css'],
			enableGlobalEmbeddedCSS: false,
		} as any
		let options = {includeFileGlobPattern: '**/*.{html,ts,js,scss,css}'}
		let cssMap = new CSSServiceMap({all: () => []} as any, {} as any, options, config)
		let htmlMap = new HTMLServiceMap({all: () => []} as any, {} as any, options, config)
		htmlMap.bindCSSServiceMap(cssMap)
		let scssText = `.a, .other {
			&-b {
				&.active {}
				@media screen { &-c {} }
			}
			.independent {}
		}
		.a-b { &-external {} }
		.a-unrelated {}
		#aa-b {}`
		let markup = `<div class="a a-b a-b-c a-b-external a-unrelated other-b other-b-c" id="aa-b"></div>`
		let htmlText = language === 'ts' ? 'const view = html`' + markup + '`' : markup
		let htmlExtension = language === 'ts' ? 'ts' : 'html'
		let htmlLanguage = language === 'ts' ? 'typescript' : 'html'
		let scssDocument = TextDocument.create('file:///workspace/style.scss', 'scss', 1, scssText)
		let htmlDocument = TextDocument.create(`file:///workspace/index.${htmlExtension}`, htmlLanguage, 1, htmlText)
		let jsText = `document.querySelector('.a-b-c'); element.classList.add('a-b-external')`
		let jsDocument = TextDocument.create('file:///workspace/query.js', 'javascript', 1, jsText)
		let cssText = `.a-b-c {}\n.a-unrelated {}`
		let cssDocument = TextDocument.create('file:///workspace/explicit.css', 'css', 1, cssText)
		cssMap.trackOpenedDocument(scssDocument)
		cssMap.trackOpenedDocument(cssDocument)
		htmlMap.trackOpenedDocument(htmlDocument)
		htmlMap.trackOpenedDocument(jsDocument)
		let document = language === 'scss' ? scssDocument : htmlDocument
		let offset = document.getText().indexOf(language === 'scss' ? '.a,' : 'a a-b') + 1
		let edit = await renameSelector(document, offset, 'renamed', htmlMap, cssMap, config)

		expect(applyChanges(scssDocument, edit!.changes![scssDocument.uri])).toBe(
			scssText.replace('.a,', '.renamed,').replace('.a-b {', '.renamed-b {')
		)

		expect(applyChanges(htmlDocument, edit!.changes![htmlDocument.uri])).toBe(
			htmlText.replace('a a-b a-b-c a-b-external', 'renamed renamed-b renamed-b-c renamed-b-external')
		)

		expect(applyChanges(jsDocument, edit!.changes![jsDocument.uri])).toBe(
			`document.querySelector('.renamed-b-c'); element.classList.add('renamed-b-external')`
		)

		expect(applyChanges(cssDocument, edit!.changes![cssDocument.uri])).toBe(`.renamed-b-c {}\n.a-unrelated {}`)
	})

	it.each(['scss', 'html', 'ts'])('renames maps-je-portrait through the full %s request path', async language => {
		let config = {
			...CONFIGURATION,
			activeHTMLFileExtensions: ['html', 'ts'],
			activeCSSFileExtensions: ['scss'],
			enableGlobalEmbeddedCSS: false,
		} as any
		let options = {includeFileGlobPattern: '**/*.{html,ts,scss}'}
		let scssText = `.maps {
			&-je-portrait {
				&.active, &.popped { color: red; }
				&:hover { color: blue; }
				&::after { content: ''; }
			}
		}`
		let markup = `<div class="maps-je-portrait"></div>`
		let htmlText = language === 'ts' ? 'const view = html`' + markup + '`' : markup
		let htmlLanguage = language === 'ts' ? 'typescript' : 'html'
		let scssDocument = TextDocument.create('file:///workspace/rename.scss', 'scss', 1, scssText)
		let htmlDocument = TextDocument.create(`file:///workspace/rename.${language === 'ts' ? 'ts' : 'html'}`, htmlLanguage, 1, htmlText)
		let cssMap = new CSSServiceMap({all: () => []} as any, {} as any, options, config)
		let htmlMap = new HTMLServiceMap({all: () => []} as any, {} as any, options, config)
		htmlMap.bindCSSServiceMap(cssMap)
		cssMap.trackOpenedDocument(scssDocument)
		htmlMap.trackOpenedDocument(htmlDocument)
		let document = language === 'scss' ? scssDocument : htmlDocument
		let oldName = language === 'scss' ? '&-je-portrait' : 'maps-je-portrait'
		let newName = language === 'scss' ? '&-portrait' : 'maps-portrait'
		let offset = document.getText().indexOf(oldName) + 2
		let prepared = await prepareRename(document, offset, htmlMap, cssMap, config)

		expect(prepared?.placeholder).toBe(oldName)
		expect(document.getText().slice(
			document.offsetAt(prepared!.range.start), document.offsetAt(prepared!.range.end),
		)).toBe(oldName)

		let edit = await renameSelector(document, offset, newName, htmlMap, cssMap, config)

		expect(edit!.changes![scssDocument.uri]).toHaveLength(1)
		expect(applyChanges(scssDocument, edit!.changes![scssDocument.uri])).toBe(scssText.replace('&-je-portrait', '&-portrait'))
		expect(applyChanges(htmlDocument, edit!.changes![htmlDocument.uri])).toBe(htmlText.replace('maps-je-portrait', 'maps-portrait'))
	})

	it.each([
		['.a { &-b { &-c {} } }', `<div class="a a-b a-b-c"></div>`, '.a', 'renamed',
			'.renamed { &-b { &-c {} } }', `<div class="renamed renamed-b renamed-b-c"></div>`],
		['#a { &-b { &-c {} } }', `<div id="a-b-c"></div>`, '#a', 'renamed',
			'#renamed { &-b { &-c {} } }', `<div id="renamed-b-c"></div>`],
		['.a { &-b { &-c {} } }', `<div class="a-b a-b-c"></div>`, '&-b', '&-new',
			'.a { &-new { &-c {} } }', `<div class="a-new a-new-c"></div>`],
		['.a { &-b {} } .a-b { &-c {} }', `<div class="a-b-c"></div>`, '.a-b', 'a-new',
			'.a { &-new {} } .a-new { &-c {} }', `<div class="a-new-c"></div>`],
	])('propagates nested dependencies when renaming %s', async (scssText, htmlText, target, newName, expectedSCSS, expectedHTML) => {
		let config = {
			...CONFIGURATION,
			activeHTMLFileExtensions: ['html'],
			activeCSSFileExtensions: ['scss'],
			enableGlobalEmbeddedCSS: false,
		} as any
		let options = {includeFileGlobPattern: '**/*.{html,scss}'}
		let cssMap = new CSSServiceMap({all: () => []} as any, {} as any, options, config)
		let htmlMap = new HTMLServiceMap({all: () => []} as any, {} as any, options, config)
		htmlMap.bindCSSServiceMap(cssMap)
		let scssDocument = TextDocument.create('file:///workspace/style.scss', 'scss', 1, scssText)
		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, htmlText)
		cssMap.trackOpenedDocument(scssDocument)
		htmlMap.trackOpenedDocument(htmlDocument)
		let offset = scssText.indexOf(target) + 1
		let edit = await renameSelector(scssDocument, offset, newName, htmlMap, cssMap, config)

		expect(applyChanges(scssDocument, edit!.changes![scssDocument.uri])).toBe(expectedSCSS)
		expect(applyChanges(htmlDocument, edit!.changes![htmlDocument.uri])).toBe(expectedHTML)
	})

	it('renames every exact class occurrence without contextual narrowing', () => {
		let htmlText = `<div class="old other" id="old"></div>`
		let cssText = `.old {}\n.old.other {}\n#old {}`
		let jsText = `document.querySelector('.old')`
		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, htmlText)
		let cssDocument = TextDocument.create('file:///workspace/style.css', 'css', 1, cssText)
		let jsDocument = TextDocument.create('file:///workspace/index.js', 'javascript', 1, jsText)
		let htmlService = new HTMLService(htmlDocument, CONFIGURATION)
		let cssService = new CSSService(cssDocument, CONFIGURATION)
		let jsService = new HTMLService(jsDocument, CONFIGURATION)
		let fromPart = htmlService.findPartAt(htmlText.indexOf('old'))!
		let defMatchPart = PartConvertor.toDefinitionMode(fromPart)
		let cssMap = Object.create(CSSServiceMap.prototype) as CSSServiceMap
		let htmlMap = Object.create(HTMLServiceMap.prototype) as HTMLServiceMap
		let matches = [
			...cssMap.findRenameMatchesFromServices([cssService], defMatchPart, fromPart),
			...htmlMap.findRenameMatchesFromServices([htmlService, jsService], defMatchPart, fromPart),
		]

		let edit = buildRenameWorkspaceEdit(fromPart, 'renamed', matches)!

		expect(applyChanges(cssDocument, edit.changes![cssDocument.uri])).toBe(`.renamed {}\n.renamed.other {}\n#old {}`)
		expect(applyChanges(htmlDocument, edit.changes![htmlDocument.uri])).toBe(`<div class="renamed other" id="old"></div>`)
		expect(applyChanges(jsDocument, edit.changes![jsDocument.uri])).toBe(`document.querySelector('.renamed')`)
	})

	it('renames ids without changing same-named classes', () => {
		let htmlText = `<div id="old" class="old"></div>`
		let cssText = `#old {}\n.old {}`
		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, htmlText)
		let cssDocument = TextDocument.create('file:///workspace/style.css', 'css', 1, cssText)
		let htmlService = new HTMLService(htmlDocument, CONFIGURATION)
		let cssService = new CSSService(cssDocument, CONFIGURATION)
		let fromPart = htmlService.findPartAt(htmlText.indexOf('old'))!
		let defMatchPart = PartConvertor.toDefinitionMode(fromPart)
		let cssMap = Object.create(CSSServiceMap.prototype) as CSSServiceMap
		let htmlMap = Object.create(HTMLServiceMap.prototype) as HTMLServiceMap
		let matches = [
			...cssMap.findRenameMatchesFromServices([cssService], defMatchPart, fromPart),
			...htmlMap.findRenameMatchesFromServices([htmlService], defMatchPart, fromPart),
		]

		let edit = buildRenameWorkspaceEdit(fromPart, 'renamed', matches)!

		expect(applyChanges(cssDocument, edit.changes![cssDocument.uri])).toBe(`#renamed {}\n.old {}`)
		expect(applyChanges(htmlDocument, edit.changes![htmlDocument.uri])).toBe(`<div id="renamed" class="old"></div>`)
	})

	it('renames a nested class selector and its expanded references', () => {
		let scssText = `.button, .link {\n\t&-old {}\n}`
		let htmlText = `<div class="button-old link-old"></div>`
		let scssDocument = TextDocument.create('file:///workspace/style.scss', 'scss', 1, scssText)
		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, htmlText)
		let scssService = new CSSService(scssDocument, CONFIGURATION)
		let htmlService = new HTMLService(htmlDocument, CONFIGURATION)
		let fromPart = scssService.findDetailedPartAt(scssText.indexOf('&-old') + 2)!
		let defMatchPart = PartConvertor.toDefinitionMode(fromPart)
		let cssMap = Object.create(CSSServiceMap.prototype) as CSSServiceMap
		let htmlMap = Object.create(HTMLServiceMap.prototype) as HTMLServiceMap
		let matches = [
			...cssMap.findRenameMatchesFromServices([scssService], defMatchPart, fromPart),
			...htmlMap.findRenameMatchesFromServices([htmlService], defMatchPart, fromPart),
		]

		let edit = buildRenameWorkspaceEdit(fromPart, '&-new', matches)!

		expect(applyChanges(scssDocument, edit.changes![scssDocument.uri])).toBe(`.button, .link {\n\t&-new {}\n}`)
		expect(applyChanges(htmlDocument, edit.changes![htmlDocument.uri])).toBe(`<div class="button-new link-new"></div>`)
		expect(() => buildRenameWorkspaceEdit(fromPart, 'new', matches)).toThrow('must start with "&"')
	})

	it('renames a nested id selector and its expanded reference', () => {
		let scssText = `#item {\n\t&-old {}\n}`
		let htmlText = `<div id="item-old"></div>`
		let scssDocument = TextDocument.create('file:///workspace/style.scss', 'scss', 1, scssText)
		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, htmlText)
		let scssService = new CSSService(scssDocument, CONFIGURATION)
		let htmlService = new HTMLService(htmlDocument, CONFIGURATION)
		let fromPart = scssService.findDetailedPartAt(scssText.indexOf('&-old') + 2)!
		let defMatchPart = PartConvertor.toDefinitionMode(fromPart)
		let cssMap = Object.create(CSSServiceMap.prototype) as CSSServiceMap
		let htmlMap = Object.create(HTMLServiceMap.prototype) as HTMLServiceMap
		let matches = [
			...cssMap.findRenameMatchesFromServices([scssService], defMatchPart, fromPart),
			...htmlMap.findRenameMatchesFromServices([htmlService], defMatchPart, fromPart),
		]

		let edit = buildRenameWorkspaceEdit(fromPart, '&-new', matches)!

		expect(applyChanges(scssDocument, edit.changes![scssDocument.uri])).toBe(`#item {\n\t&-new {}\n}`)
		expect(applyChanges(htmlDocument, edit.changes![htmlDocument.uri])).toBe(`<div id="item-new"></div>`)
	})

	it('keeps explicit excludes authoritative over always-include patterns', () => {
		let test = new TrackingTest({
			includeFileGlobPattern: '**/*.css',
			excludeGlobPattern: '**/node_modules/**',
			alwaysIncludeGlobSharer: {match: () => true} as any,
		})
		let dependencyPath = 'D:/workspace/node_modules/package/style.css'

		expect(test.shouldExcludePath(dependencyPath)).toBe(false)
		expect(test.matchesExcludePath(dependencyPath)).toBe(true)
	})

	it('omits excluded tracked files from the workspace edit', async () => {
		let config = {
			...CONFIGURATION,
			activeHTMLFileExtensions: ['html'],
			activeCSSFileExtensions: ['css'],
			ignoreSameNameCSSFile: false,
			enableGlobalEmbeddedCSS: false,
		} as any
		let options = {
			includeFileGlobPattern: '**/*.{html,css}',
			excludeGlobPattern: '**/node_modules/**',
			alwaysIncludeGlobSharer: {match: () => true} as any,
		}
		let documents = {all: () => []} as any
		let cssMap = new CSSServiceMap(documents, {} as any, options, config)
		let htmlMap = new HTMLServiceMap(documents, {} as any, options, config)
		htmlMap.bindCSSServiceMap(cssMap)

		let htmlDocument = TextDocument.create('file:///workspace/index.html', 'html', 1, `<div class="old old-excluded"></div>`)
		let cssDocument = TextDocument.create('file:///workspace/style.css', 'css', 1, `.old {}`)
		let dependencyDocument = TextDocument.create('file:///workspace/node_modules/package/style.css', 'css', 1, `.old { &-excluded {} }`)
		htmlMap.trackOpenedDocument(htmlDocument)
		cssMap.trackOpenedDocument(cssDocument)
		cssMap.trackOpenedDocument(dependencyDocument)

		let edit = await renameSelector(htmlDocument, htmlDocument.getText().indexOf('old'), 'new', htmlMap, cssMap, config)

		expect(Object.keys(edit!.changes!)).toEqual([cssDocument.uri, htmlDocument.uri])
		expect(edit!.changes![dependencyDocument.uri]).toBeUndefined()
		expect(applyChanges(htmlDocument, edit!.changes![htmlDocument.uri])).toBe(`<div class="new old-excluded"></div>`)
	})
})
