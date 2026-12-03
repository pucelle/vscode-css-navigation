import {CSSTokenTree} from '../trees'
import {BaseService} from './base-service'
import {LanguageIds} from '../language-ids'
import {getPathExtension} from '../../utils'


/** Gives CSS service for one CSS file. */
export class CSSService extends BaseService {

	protected makeTree() {
		let languageId = this.document.languageId as CSSLanguageId

		// VS Code can open a supported file such as .sass as plaintext.
		if (!LanguageIds.isCSSSyntax(languageId)) {
			languageId = getPathExtension(this.document.uri) as CSSLanguageId
		}

		return CSSTokenTree.fromString(this.document.getText(), 0, languageId)
	}
}
