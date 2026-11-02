import {Range, TextEdit, WorkspaceEdit} from 'vscode-languageserver'
import {TextDocument} from 'vscode-languageserver-textdocument'
import {
	CSSServiceMap,
	HTMLServiceMap,
	Part,
	PartComparer,
	PartConvertor,
	PartType,
} from './languages'
import {PartDocumentMatch} from './languages/services/base-service-map'
import {CSSSelectorDetailedPart} from './languages/parts/part-css-selector-detailed'
import {getPathExtension} from './utils'


/** Rename result. */
export interface PrepareRenameResult {
	range: Range
	placeholder: string
}


/** Get the class or id part at the rename position. */
async function getRenamePart(
	document: TextDocument,
	offset: number,
	htmlServiceMap: HTMLServiceMap,
	cssServiceMap: CSSServiceMap,
	configuration: Configuration,
): Promise<Part | null> {
	let extension = getPathExtension(document.uri)

	let serviceMap = configuration.activeHTMLFileExtensions.includes(extension)
		? htmlServiceMap
		: configuration.activeCSSFileExtensions.includes(extension)
			? cssServiceMap
			: null

	if (!serviceMap || serviceMap.isRenameExcludedURI(document.uri)) {
		return null
	}

	let service = await serviceMap.forceGetServiceByDocument(document)
	let part = service?.findDetailedPartAt(offset)

	return part && getRenameKind(part) ? part : null
}


/** Prepare class/id rename and select only the editable identifier syntax. */
export async function prepareRename(
	document: TextDocument,
	offset: number,
	htmlServiceMap: HTMLServiceMap,
	cssServiceMap: CSSServiceMap,
	configuration: Configuration,
): Promise<PrepareRenameResult | null> {
	let part = await getRenamePart(document, offset, htmlServiceMap, cssServiceMap, configuration)
	if (!part || part.rawText === '&') {
		return null
	}

	let [start, end] = getRenameOffsets(part)
	return {
		range: Range.create(document.positionAt(start), document.positionAt(end)),
		placeholder: document.getText().slice(start, end),
	}
}


/** Rename a class or id and the expanded suffix names that inherit its new name. */
export async function rename(
	document: TextDocument,
	offset: number,
	newName: string,
	htmlServiceMap: HTMLServiceMap,
	cssServiceMap: CSSServiceMap,
	configuration: Configuration,
): Promise<WorkspaceEdit | null> {
	let fromPart = await getRenamePart(document, offset, htmlServiceMap, cssServiceMap, configuration)
	if (!fromPart || fromPart.rawText === '&') {
		return null
	}

	validateNewName(fromPart, newName)

	let defMatchPart = PartConvertor.toDefinitionMode(fromPart)
	let replacements = makeSemanticReplacementMap(fromPart, newName)

	let nestingMatches = [
		...await cssServiceMap.getRenameNestingMatches(defMatchPart.type),
		...await htmlServiceMap.getRenameNestingMatches(defMatchPart.type),
	]

	extendNestedReplacements(replacements, nestingMatches)

	let expandedPart = new CSSSelectorDetailedPart(
		defMatchPart.type, defMatchPart.rawText, -1, -1, [...replacements.keys()], true, 0,
	)

	let matches = [
		...await cssServiceMap.findRenameMatches(defMatchPart, expandedPart),
		...await htmlServiceMap.findRenameMatches(defMatchPart, expandedPart),
	].filter(match => {
		let map = configuration.activeCSSFileExtensions.includes(getPathExtension(match.document.uri))
			? cssServiceMap
			: htmlServiceMap
		return !map.isRenameExcludedURI(match.document.uri)
	})

	return makeRenameWorkspaceEdit(replacements, matches)
}


/** Build a workspace edit from already collected matches. Exported for focused testing. */
export function buildRenameWorkspaceEdit(fromPart: Part, newName: string, matches: readonly PartDocumentMatch[]): WorkspaceEdit | null {
	validateNewName(fromPart, newName)

	let replacements = makeSemanticReplacementMap(fromPart, newName)
	return makeRenameWorkspaceEdit(replacements, matches)
}


/** Build deduplicated edits from all direct and inherited semantic replacements. */
function makeRenameWorkspaceEdit(replacements: ReadonlyMap<string, string>, matches: readonly PartDocumentMatch[]): WorkspaceEdit | null {
	let changes: Record<string, TextEdit[]> = {}
	let seen = new Set<string>()

	for (let {part, document} of matches) {
		let replacement = makeReplacement(part, replacements)
		if (!replacement) {
			continue
		}

		let [start, end] = getRenameOffsets(part)
		if (replacement === document.getText().slice(start, end)) {
			continue
		}

		let key = `${document.uri}:${start}:${end}`
		if (seen.has(key)) {
			continue
		}
		seen.add(key)

		let edit = TextEdit.replace(
			Range.create(document.positionAt(start), document.positionAt(end)),
			replacement,
		)
		let documentChanges = changes[document.uri] ??= []
		documentChanges.push(edit)
	}

	return Object.keys(changes).length > 0 ? {changes} : null
}


/** Follow actual &-suffix declarations, including dependencies defined in other files. */
function extendNestedReplacements(replacements: Map<string, string>, matches: readonly PartDocumentMatch[]) {
	let changed = true

	while (changed) {
		changed = false

		for (let {part} of matches) {
			let suffix = part.escapedText.slice(1)

			for (let oldText of PartComparer.mayFormatted(part)) {
				if (replacements.has(oldText) || !oldText.endsWith(suffix)) {
					continue
				}

				let prefix = oldText.slice(0, -suffix.length)
				let newPrefix = replacements.get(prefix)
				if (newPrefix !== undefined) {
					replacements.set(oldText, newPrefix + suffix)
					changed = true
				}
			}
		}
	}
}


/** Identify class and id syntax supported by rename. */
function getRenameKind(part: Part): 'class' | 'id' | null {
	if (part.type === PartType.Class
		|| part.type === PartType.CSSSelectorClass
		|| part.type === PartType.CSSSelectorQueryClass
		|| part.type === PartType.ReactDefaultImportedCSSModuleClass
		|| part.type === PartType.ImportedCSSModuleProperty
	) {
		return 'class'
	}

	if (part.type === PartType.Id
		|| part.type === PartType.CSSSelectorId
		|| part.type === PartType.CSSSelectorQueryId
	) {
		return 'id'
	}

	return null
}


/** Whether this selector uses a Sass parent reference. */
function isNestingPart(part: Part): boolean {
	return part.isSelectorDetailedType() && part.rawText.startsWith('&')
}


/** Validate the replacement while retaining nested-selector syntax. */
function validateNewName(fromPart: Part, newName: string) {
	if (isNestingPart(fromPart)) {
		if (!/^&(?:[\w-]|\\.)+$/.test(newName)) {
			throw new Error('A nested selector rename must start with "&".')
		}
	}
	else if (!/^[\w-]+$/.test(newName)) {
		throw new Error('A class or id rename must be a single identifier without ".", "#", or "&".')
	}
}


/** Select the editable identifier, including & only for nested selectors. */
function getRenameOffsets(part: Part): [number, number] {
	if (isNestingPart(part)) {
		return [part.start, part.end]
	}

	if (part.type === PartType.CSSSelectorClass
		|| part.type === PartType.CSSSelectorId
		|| part.type === PartType.CSSSelectorQueryClass
		|| part.type === PartType.CSSSelectorQueryId
	) {
		return [part.start + 1, part.end]
	}

	return [part.start, part.end]
}


/** Map the source selector's expanded names to their requested replacements. */
function makeSemanticReplacementMap(fromPart: Part, newName: string): Map<string, string> {
	let defType = PartConvertor.typeToDefinition(fromPart.type)

	let oldTexts = PartComparer.mayFormatted(fromPart).map(text => {
		return PartConvertor.textToType(text, fromPart.type, defType)
	})

	let identifier = getRenameKind(fromPart) === 'class' ? '.' : '#'
	let replacements = new Map<string, string>()

	if (!isNestingPart(fromPart)) {
		for (let oldText of oldTexts) {
			replacements.set(oldText, identifier + newName)
		}
		return replacements
	}

	let oldSuffix = fromPart.rawText.slice(1)
	let newSuffix = newName.slice(1)

	for (let oldText of oldTexts) {
		if (!oldSuffix || !oldText.endsWith(oldSuffix)) {
			throw new Error('The nested selector cannot be renamed without changing its Sass nesting semantics.')
		}

		replacements.set(oldText, oldText.slice(0, -oldSuffix.length) + newSuffix)
	}

	return replacements
}


/** Convert an expanded rename back to the local selector or reference syntax. */
function makeReplacement(part: Part, replacements: ReadonlyMap<string, string>): string | null {
	let defType = PartConvertor.typeToDefinition(part.type)
	
	let semanticTexts = PartComparer.mayFormatted(part).map(text => {
		return PartConvertor.textToType(text, part.type, defType)
	})

	let matched = semanticTexts.filter(text => replacements.has(text))
	if (matched.length === 0) {
		return null
	}

	if (isNestingPart(part)) {

		// Bare parent references inherit the renamed selector without a separate edit.
		if (part.rawText === '&') {
			return null
		}

		let suffix = part.escapedText.slice(1)
		let nestedReplacements = new Set(matched.map(oldText => {
			let newText = replacements.get(oldText)!
			if (!suffix || !oldText.endsWith(suffix)) {
				throw new Error('A matching nested selector cannot represent the requested rename safely.')
			}

			let oldPrefix = oldText.slice(0, -suffix.length)
			let prefix = replacements.get(oldPrefix) ?? oldPrefix
			if (!newText.startsWith(prefix)) {
				throw new Error('The requested name would change the meaning of a matching nested selector.')
			}

			return '&' + newText.slice(prefix.length)
		}))

		if (nestedReplacements.size !== 1) {
			throw new Error('The nested selector expands to incompatible rename results.')
		}

		return [...nestedReplacements][0]
	}

	let newTexts = new Set(matched.map(text => replacements.get(text)!))
	if (newTexts.size !== 1) {
		throw new Error('The selector expands to incompatible rename results.')
	}

	return [...newTexts][0].slice(1)
}
