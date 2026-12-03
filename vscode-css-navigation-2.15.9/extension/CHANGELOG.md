# ChangeLog


## [2.15.9]

- Support nested class name renaming when parent prefix renamed.
- Avoid multiple changes cause server restart for multiple times and trigger errors.


## [2.15.8]

- Fix the issue when renaming `&-xxx{}` while including more `&-...` inside.


## [2.15.7]

- `classList.add('xxx' + ...)`, `xxx` will not parsed as class name.


## [2.15.6]

- Fix an infinite code parsing issue.


## [2.15.5]

- Support resolving CSS variable which point to another variable.


## [2.15.4]

- Will not recognized as class names: `className = fn('xxx')`, `className = 'xxx' + `.
- Will recognized as class names: `public className = 'xxx'`, `override className: string = 'xxx'`.


## [2.15.3]

- Fix input `[` cause complete as `[][aria...]`.


## [2.15.2]

- Fix `classList.add('xxx', 'xxx')`, only the first parameter recognized as class name issue.


## [2.15.1]

- Fix many class name missing warnings appear issue.


## [2.15.0]

- Support CSS Module completion and definition lookup for imported module objects throughout JavaScript and TypeScript files. for [#134](https://github.com/pucelle/vscode-css-navigation/issues/134).
- Add configurable class-name diagnostic exclusions, including wildcard matching and Workspace/User Settings quick fixes. for [#128](https://github.com/pucelle/vscode-css-navigation/issues/128).
- Prefer CSS definitions whose selector-wrapper children match the source HTML tag, id, and class selectors, and use the same context to narrow references. for [#126](https://github.com/pucelle/vscode-css-navigation/issues/126).
- Support class name discovery for expressions like `xxxClassName = ['classes', ...] / {'class': true} / a ? 'class1' : 'class2'`, for [#122](https://github.com/pucelle/vscode-css-navigation/issues/122).
- Support property selectors: [disabled] [checked] [selected] [hidden] [type=...] [aria-*=...] [data-*=...], for [#53](https://github.com/pucelle/vscode-css-navigation/issues/53) and [#121](https://github.com/pucelle/vscode-css-navigation/issues/121).
- Support `@include` sass mixin code parsing, for [#110](https://github.com/pucelle/vscode-css-navigation/issues/110).
- Support `:is` and `:where` as reference, for [#80](https://github.com/pucelle/vscode-css-navigation/issues/80).
- Preserve VS Code's built-in color decorators in JavaScript and TypeScript files while CSS variable color previews are enabled.
- Restore the `ignoreSameNameCSSFile` option, which excludes generated CSS files when a same-name SCSS, Sass, or Less source exists.
- Apply ordinary configuration changes to running language servers; restart only when file tracking or parsing topology changes.
- Support class and id renaming.



## [2.14.0]

- Upgrade `vscode-languageclient` / `vscode-languageserver` to `^10` (and `vscode-uri` to `^3`). This fixes `Couldn't start client CSS Navigation`, which was caused by the old `vscode-languageclient@4` / `vscode-languageserver@6` stack being incompatible with the newer `vscode-languageserver-protocol@3.18` / `vscode-jsonrpc@9` that a fresh install resolves to.
- Raise the minimum VSCode engine to `^1.91.0` (required by `vscode-languageclient@10`).
- Replace the deprecated `vscode` package with `@types/vscode`, and switch the e2e tests to `@vscode/test-electron` + `mocha`.


## [2.13.1]

- Fix `maxFileCount` not fully work issue.


## [2.13.0]

- Merge pull request from `AgentRBY@github.com`, and add a new option `maxFileCount` for large projects.


## [2.12.6]

- Upgrade minimatch dependency since older version have safe risk.


## [2.12.5]

- Support embedded React HTML syntax in event handlers like `<div onClick={() => <div className="class1">}>`.


## [2.12.4]

- Fix when complete when no character inputted, class name starts with a `.`.


## [2.12.3]

- Support class names start with `-`.


## [2.12.2]

- Support `.classList.add('...')`.


## [2.12.1]

- Fix a script error in 2.12.0.


## [2.12.0]

- For [#116](https://github.com/pucelle/vscode-css-navigation/issues/116), support `@css-ignore` in a css comment to ignore diagnostic.
- For [#124](https://github.com/pucelle/vscode-css-navigation/issues/124), when self close tag includes anonymous callback as attribute.
- For [#122](https://github.com/pucelle/vscode-css-navigation/issues/122), support `xxxClassNameXXX = 'classes'`, `xxx_class_name_xx`, and `{xxxClassNameXXX: 'classes'}`.


## [2.11.3]

- Fix [#123](https://github.com/pucelle/vscode-css-navigation/issues/123), when React JSX code includes RegExp.


## [2.11.2]

- Fix sometimes quote marks in comment wrongly affect js codes.


## [2.11.1]

- Fix for [#120](https://github.com/pucelle/vscode-css-navigation/issues/120), scenario when react element syntax contains comments.


## [2.11.0]

- Add a class name token scanner for complex class-names embedded in `className=...`, `:class=...`...
- Fix [#116](https://github.com/pucelle/vscode-css-navigation/issues/116), partial of [#120](https://github.com/pucelle/vscode-css-navigation/issues/120). 


## [2.10.0]

- Rename option `enableIdAndClassNameCompletion` to `enableCompletions`.
- Add option `enablesCustomTagCompletion`, to fix [#119](https://github.com/pucelle/vscode-css-navigation/issues/119).
- Fixes [#116](https://github.com/pucelle/vscode-css-navigation/issues/116), [#117](https://github.com/pucelle/vscode-css-navigation/issues/117). 


## [2.9.4]

- `alwaysIncludeGlobPatterns` can include html files.


## [2.9.3]

- Fixes [#114](https://github.com/pucelle/vscode-css-navigation/issues/114), supports more react class module syntax, otherwise support definition code-lens for css module.


## [2.9.2]

- Fixes a plugin hang-on problem.


## [2.9.0]

- For [#112](https://github.com/pucelle/vscode-css-navigation/issues/112), and support escaped class name like `xl:w-1/6` in Tailwind.


## [2.8.4]

- Fix [#111](https://github.com/pucelle/vscode-css-navigation/issues/111), and will treat react imported class names `className={style.className}` as class name reference.


## [2.8.3]

- Fix a parsing issue for [#109](https://github.com/pucelle/vscode-css-navigation/issues/109).


## [2.8.2]

- Reduce bundle size.
- Fix [#109](https://github.com/pucelle/vscode-css-navigation/issues/109), resolve syntaxes like `:class="a ? 'b' : 'c'"`.


## [2.8.1]

- Option `enableClassNameDefinitionDiagnostic` changes back to `false` because not work with some css modules.


## [2.8.0]

- Provides Class Name CodeLens feature.
- Option `enableClassNameDefinitionDiagnostic` becomes `true` by default.


## [2.7.3]

- Fix the issue where inputting `-` before property declarations can't trigger css variable name completion.


## [2.7.2]

- Fix an issue which will cause wrong offset for embedded CSS .
- Reduce re-diagnose frequency.


## [2.7.1]

- Update readme to provide detailed description about diagnostic feature.
- Option `enableSharedCSSFragments` rename to `enableGlobalEmbeddedCSS`.


## [2.7.0]

- Provides `enableGlobalEmbeddedCSS` option, if your HTML codes contain imported CSS or CSS fragments which should be shared across whole workspace, you can set it to `true`.
- Provides css class name reference diagnostic service, can set `enableClassNameReferenceDiagnostic=true` to enable it.
- Supports loading remote css sources.
- Changes `enableClassNameDiagnostic` to `enableClassNameDefinitionDiagnostic`.


## [2.6.0]

- For [#107](https://github.com/pucelle/vscode-css-navigation/issues/107), supports class name diagnostic.
- Change option `enableCSSVariableColor` to `enableCSSVariableColorPreview`.


## [2.5.0]

- For [#106](https://github.com/pucelle/vscode-css-navigation/issues/106), supports css variable name completion when overwriting variable value.


## [2.4.0]

- Now will show CSS selector comment and several style properties on completion items.
- Adjust CSS Selector hover info to place comment in the head.


## [2.3.10]

- Fix [#104](https://github.com/pucelle/vscode-css-navigation/issues/104), will not suggest for react components as a tag selector in CSS.


## [2.3.9]

- Fix [#103](https://github.com/pucelle/vscode-css-navigation/issues/103), now self-closed React Element like `<Image />` can be rightly detected.
- Fix a parsing issue when js codes contain `/`.


## [2.3.8]

- For [#102](https://github.com/pucelle/vscode-css-navigation/issues/102), When finding references, will exclude current selector from reference list.
  But you will still find it exist until we can find a way to disable VSCode built-in CSS Reference feature.


## [2.3.7]

- Add `astro` to HTML file extension list.
- CSS Selector Hover message format adjusted, has a space after selector, before `{`.


## [2.3.6]

- Fix the issue that `style.setProperty('--')` can't get completion.


## [2.3.5]

- Fix an issue that cause wrongly parsing self-close tag.


## [2.3.4]

- Now the class name can be completed without needing to input the first character.


## [2.3.3]

- Fix the issue that files included by `alwaysIncludeGlobPatterns` get excluded by excluding rules.
- Fix the issue that sometimes template literal html`...` can't be rightly parsed.


## [2.3.2]

- Provides more detailed error log about which file is failed to parse.
- One file parsing failed will not cause whole service crush.


## [2.3.1]

- Fix the issue that can't resolve HTML imports like `<link rel="stylesheet" href="...">`.


## [2.3.0]

- Removes `ignoreSameNameCSSFile` option, if you are using it, use `excludeGlobPatterns` or `ignoreFilesBy` instead.
- Fix the issue that can't find references from not opened js or ts files.
- Can rightly release those not been included in workspace resources after they get closed.
- Will release long-unused resources, and reload them again if required.
- Can follow import chain when searching definitions.


## [2.2.2]

- `ignoreFilesBy` not affect HTML files when looking for references.
- Will release opened and imported documents after they are not in use.


## [2.2.1]

- Fix an issue which will cause css variable service crash when reference tag selector.


## [2.2.0]

- Provides full **CSS Variable** service include **Definition / Completion / Reference / Hover**
- Shows color and value preview in css variable completion list.
- Will start css variable completion after input `--`, no need to input `var()`.
- Provides a `disableOwnCSSVariableCompletion` option to avoid css variable completion with default completion service.
- Fix a crash issue when doing css variable completion.
- Improves searching performance.


## [2.1.2]

- Fix an issue which will cause parsing core stuck when have HTML comments.


## [2.1.1]

- Completion items get numeric sorting, e.g.:
	- before: `.class1`, `.class10`, `.class2`
	- after: `.class1`, `.class2`, `.class10`


## [2.1.0]

- Fix the bug that can't get new definition/completion after document edited.
- Clean repetitive completion items, now they will never repeat. (except repeat with that provided by other plugins)
- Now completion items have different icons to match their types.
- Provides service for `html` and `css` template literal, this is useful when you are using frameworks like `lit.html`.
- Better React JSX Element detection.


## [2.0.3]

- Fix [#94](https://github.com/pucelle/vscode-css-navigation/issues/94) - error "Duplicate capture group name" and cause plugin crash, thanks to `onetrev@github` .


## [2.0.2]

- Fix a token parser issue which will cause wrongly paring typescript documents and cause plugin stuck.


## [2.0.1]

- Rename `ignoreCustomElement` to `ignoreCustomAndComponentTagDefinition`, and it affects Component Tag like React Component.


## [2.0.0]

- Upgrade to a new parsing core, same efficient, more stable, codes cleaner.
- Supports class name hover action, thanks to `sduzair@github` from [#92](https://github.com/pucelle/vscode-css-navigation/issues/92).
- Supports CSS Variable finding definition, completion and reference features.
- Supports language features for selector like codes like jquery selector `$('.class-name')`, document query selector...
- Now finding references can be started from HTML or CSS files, and will always find from both HTML and CSS files.
- Options `alwaysIncludeImportedFiles` and `alsoSearchDefinitionsInStyleTag` were removed, these two features are always enabled.
- Codes have got a big change, if you meet any problem with new version, please notify me at [https://github.com/pucelle/vscode-css-navigation/issues].


## [1.15.1]

- Fix [#93](https://github.com/pucelle/vscode-css-navigation/issues/93), will not miss sass nesting selectors when selector name contains interpolation `#{...}`.


## [1.15.0]

- Can only read at most 1000 files when doing finding definitions or references, this can avoid searching stuck when a workspace have too many..., e.g., pre-rendered HTML files.
- Changes README by [#91](https://github.com/pucelle/vscode-css-navigation/issues/91).


## [1.14.1]

- Merge codes from `wolfsilver@github`, goto definition will always pick closest path of current path.
- Can find references like `:class="x.x"` that located in `vue` files.


## [1.14.0]

- Fixes many bugs, reduce package size.


## [1.13.0]

- Supports auto completion in a CSS-like document, will complete for custom element names, class names and ids that exist in html documents.


## [1.12.0]

- Supports tab-indented Sass syntax.


## [1.10.0]

- Adds `enableLogLevelMessage`, removes `preloadCSSFiles`.
- Can goto files after clicking `<link href="...">` or `@import "..."`.
- Supports completion for inner style tags.
- Can goto definition from HTML to HTML.


## [1.9.0]

- Can specifies always include some sources even they should be ignores from `excludeGlobPatterns`, `.gitignore` or `.npmignore`.


## [1.8.0]

- Supports ignores files by `.gitignore` or `.npmignore`.


## [1.7.0]

- Supports disabling all four main functionality separately.


## [1.6.0]

- Will always load files from `@import ...` for CSS files even it's in `node_modules`.

## [1.5.0]

- Supports `Module CSS`.


## [1.4.0]

- Will aspect nested `.gitignore` and `.npmignore` in different folders when looking for CSS definitions.
- Fix the issue that `class="..."` can't be recognized in `jsx` and `tsx` file.
- Can find CSS definitions in ES template css`...`.


## [1.3.0]

- Will ignore the files listed in `.gitignore` when looking for CSS definitions.


## [1.2.0]

- Now `.any-class.class1` and `p.class1` will match definition for `.class1`.


## [1.1.0]

- Supports looking for CSS definitions in `JSX` language.


## [1.0.3]

- Skips `coverage` directory.


## [1.0.2]

- Fix `a{@at-root b}` -> `a b`.


## [1.0.1]

- First release.
