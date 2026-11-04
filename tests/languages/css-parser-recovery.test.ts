import {describe, expect, it} from 'vitest'
import {TextDocument} from '../../server/node_modules/vscode-languageserver-textdocument'
import {CSSService} from '../../server/src/languages'


describe('partially edited SCSS', () => {
	it.each([
		`.layout { &-header { &:hover { color: var(--primary); } } }`,
		`@media (min-width: 800px) { .layout, .other { &-body { display: grid; } } }`,
		`@mixin layout($width: 20px) { .layout { @include spacing((padding: var(--space))); } }`,
	])('keeps parsing incomplete selector, command and declaration prefixes: %s', source => {
		for (let index = 0; index < source.length; index++) {
			if (!/[{}:;()&]/.test(source[index])) {
				continue
			}

			let document = TextDocument.create('file:///workspace/layout.scss', 'scss', 1, source.slice(0, index + 1))
			expect(() => new CSSService(document, {} as any)).not.toThrow()
		}
	})
})
