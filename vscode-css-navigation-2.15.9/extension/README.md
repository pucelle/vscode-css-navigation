<h1 align="left">
    <img src="https://github.com/pucelle/vscode-css-navigation/raw/master/images/logo.png" width="32" height="32" alt="Using magnifying class to view CSS" />
    CSS Navigation - VSCode Extension
</h1>

Provides CSS **Completion**, **Finding Definition**, **Finding References**, **Diagnostic**, **Hover**, **Workspace Symbols** services for HTML, JS, TS, JSX, Vue and more languages across whole workspace.


## Features


### Explain Class Name Detection in JavaScript and TypeScript

##### querySelector, classList.add, $

Selector strings in `querySelector`, `querySelectorAll`, and `$()`, and literal arguments in `classList.add`, are detected separately and do not require a matching variable name. For `classList.add`, detection reads consecutive literal arguments from the start and stops at the first non-literal argument.

```javascript
document.querySelector('.item.selected');
document.querySelectorAll('.item');
$('.item');
element.classList.add('item', 'selected');
```

##### variables and properties

CSS Navigation detects literal class names in JavaScript and TypeScript so you can find their CSS definitions, hover over them, and find their references. It scans source code without evaluating expressions or following variable values at runtime.

For variable declarations and property initializers, the name must match option `jsClassNameReferenceNames`. The default patterns are `["*ClassName*", "*class_name*"]`; `*` matches zero or more letters, digits, or underscores. For example, these names match: `className`, `itemClassName`, and `item_class_name`.

```typescript
const itemClassName = 'item item-large'; // Detects item and item-large.
this.activeClassName = 'active';
const options = {itemClassName: 'item'};

class ItemView {
    subsectionClassName: string = 'd2-item-bases-drop';
    selectedClassName = 'selected';
    private readonly rootClassName: string = 'item-view';
}
```


### Renaming, Property Selector - New in V2.15

In v2.15, we support:

- class and id renaming.
- property selectors: [disabled] [checked] [selected] [hidden] [type=...] [aria-*=...] [data-*=...].
`:is` and `:where`.
- `ignoreSameNameCSSFile` option, which excludes generated CSS files when a same-name SCSS, Sass, or Less source exists.



### Class Name CodeLens - New in V2.8

Since v2.8.0, this plugin provides **Class Name CodeLens** feature. You should set following options to `true` to enable:

- Set `enableDefinitionCodeLens` option to `true` to enable definition code lens.
![code-lens-definition](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/code-lens-definition.jpg)

- Set `enableReferenceCodeLens` option to `true` to enable reference code lens.
![code-lens-reference](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/code-lens-reference.jpg)

Otherwise, you should also ensure vscode settings `editor.codeLens` to be `true`.



### Class Name Diagnostics - New in V2.7

Since v2.7.0, this plugin provides **Class Name Diagnostics** feature:

- Set `enableClassNameDefinitionDiagnostic` option to `true` to enable definition diagnostic.
![class-name-definition-diagnostic](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/class-name-definition-diagnostic.jpg)

- Set `enableClassNameReferenceDiagnostic` option to `true` to enable reference diagnostic.
![class-name-reference-diagnostic](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/class-name-reference-diagnostic.jpg)

Use `diagnosticIgnoredClassNames` to suppress diagnostics for classes supplied by generated or external CSS. Exact names and `*` wildcards are supported. Diagnostic quick fixes can add a reported name to Workspace or User Settings.



### CSS Variable Services - New in V2.2

Since v2.2.0, this plugin provides full **CSS Variable** service include **Definition / Completion / Reference / Hover**.

And it provides color preview besides color type css variables, recently supported color formats: hex, rgb, rgba, hsl, hsla.

For CSS Modules imported with a default import, namespace import, or `require`, it provides module-scoped completion and go-to-definition for dot and bracket property access in JavaScript and TypeScript files.

![css-variable](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/css-variable.gif)



### Class Name and ID Hover Info - New in V2.0

When mouse hover at a Class Name / Id / CSS Variable, will show it's description (leading comment) and first several style properties.

You may configure `maxHoverStylePropertyCount` to specify **How Many Style Properties** to show. If you don't want style properties, set `maxHoverStylePropertyCount` to `0`.

![hover](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/hover.jpg)



### Class Name, CSS Variable and ID Completion

Provides Class Name/ Id / CSS Variable completion for your HTML files, and if you have specified some class name or id in HTML files, can also complete them in CSS files.

![completion](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/completion.gif)



### Go to Definition and Peek Definition

Choose **Go to definition** or **Peek definition**, the extension will search related CSS & Scss & Less selectors in current workspace folder.

The places you can goto definitions:

- HTML (or files whose extension included by `activeHTMLFileExtensions` option): _<_`html-tag`_>_, _class=_"`class-name`_"_, _id="_`id-name`_"_.
- Jquery & DOM Selector: _$('_`class-name`_')_, x._querySelector('_`class-name`_')_, x._querySelectorAll('_`class-name`_')_.
- CSS Variables: `var(--css-variable-name)`.
- JSX & TSX: _className="_`class-name`_"_, _className={"_`class-name`_"}_ and others.
- Vue: :class="_`class-name`_", :class="{_`'class-name'`_ : ... }"
- If want more, give me a feedback.

![definition](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/definition.gif)



### Find All References and Peek References

Supports looking for CSS selector references across all HTML & CSS files of workspace folder.

When your workspace folder having too much HTML like files, parsing them all may cause stuck, so it limits to read at most 500 files.

![reference](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/reference.gif)



### Workspace symbols

Allows to search workspace symbols from CSS & Scss & Less files across all activated workspace folders.

You may open workspace symbol popup by `Go / Goto Symbol in Workspace`, or use shortcut key `Ctrl+T` to open it.

![workspace-symbol](https://github.com/pucelle/vscode-css-navigation/raw/HEAD/images/workspace-symbol.gif)



### Miscellaneous Features

- Can goto referenced files after clicking url part of `<link href="...">` or `@import "..."`, and several more.
- Completions sort by numbers, e.g.: `.class1`, `.class2`, `.class10`.



### Note about JSX

Note that the JSX template doesn't provide completion for attribute value by default, you may trigger it manually by clicking `Ctrl + Space`, or change settings:

```json
editor.quickSuggestions": {
    "other": true,
    "comments": false,
    "strings": true
},
```



## Configuration

<!-- prettier-ignore -->
| Name                                    | Description
| ---                                     | ---
| `activeHTMLFileExtensions`              | The languages of the html files, in where you can `go to definition`. Default value is `["html", "ejs", "erb", "php", "hbs", "js", "ts", "jsx", "tsx", "vue", "twig"]`.
| `activeCSSFileExtensions`               | The extensions of the CSS files, only the matched files you can `go to` and `peek`. Default value is `["css", "less", "scss"]`. Currently not support other languages, you can specify more extensions, but the related files will be parsed as CSS.
| `excludeGlobPatterns`                   | A glob pattern, defines paths to exclude from when searching for CSS definitions. Default value is `["**/node_modules/**", "**/bower_components/**", "**/vendor/**", "**/coverage/**"]`.
| `alwaysIncludeGlobPatterns`             | A glob pattern, which always use `/` as a path separator, files match will always be included even they match `excludeGlobPatterns` or listed in `.gitignore` or `.npmignore`, or out of workspace directory. Strongly suggest you specifies the full start path, or relative path of current workspace, but should not specifies as start with `**/`. Otherwise, if you don't want specifying this, just open the files you want to import in vscode works too. E.g.: `[node_modules/xxx/css/*.css]`.
| `searchAcrossWorkspaceFolders`          | When `false` by default, only search CSS definition in current workspace folder. If your workspace folder requires css references from another workspace folder in current workspace, you should set this to `true`.
| `ignoreSameNameCSSFile`                 | Whether to ignore a CSS file when an SCSS, Sass, or Less file with the same basename exists in the same directory. Useful when preprocessors compile to a same-name CSS file. Default value is `true`.
| `ignoreCustomAndComponentTagDefinition` | When `true` by default, Custom-Element or Component tag (like React Component) definition going from HTML to CSS will be ignored, such that it goes to it's custom-element or component definition place directly which has implemented by other plugins.
| `ignoreFilesBy`                         | Specifies this to ignore files and directories list in `.gitignore` or `.npmignore` when looking for css definitions. Default value is `[".gitignore"]`.
| `maxHoverStylePropertyCount`            | When mouse hover at a class or id attribute, how many style properties at most should show. This option also affects the style properties in css selector completion description. Default value is `4`.
| `maxFileCount`                          | The maximum number of files to scan per file type. Increase this in large projects if some files are missing. Default value is `1000`.
| `enableLogLevelMessage`                 | Whether to enable log level message, set it to `true` for debugging.
| `enableGoToDefinition`                  | Whether to enable goto definition service. Default value is `true`.
| `enableWorkspaceSymbols`                | Whether to enable workspace symbol service. Default value is `true`.
| `enableCompletions`                     | Whether to enable id and class name and other completions in HTML and CSS files. Default value is `true`.
| `enableCustomTagCompletion`             | Whether to enable custom tag name completion in HTML and CSS files. Default value is `true`. Also needs `enableCompletions` to be `true` to enable.
| `enableFindAllReferences`               | Whether to enable finding references service. Default value is `true`.
| `enableHover`                           | Whether to enable id and class name hover service. Default value is `true`.
| `enableCSSVariableColorPreview`         | Whether to enable CSS variable color preview. If enabled, a color preview box is shown beside color-type CSS variables. Default value is `true`.
| `enableClassNameDefinitionDiagnostic`   | Whether to enable class name definition diagnostic - if can't find definition for a class name in a HTML file, will show a warn message. Default value is `false`.
| `enableClassNameReferenceDiagnostic`    | Whether to enable class name reference diagnostic - if can't find any reference for a class name in a CSS file, will show a warn message. Default value is `false`.
| `jsClassNameReferenceNames`             | JS variable and property names whose initializers are scanned for literal class names. `*` matches zero or more word characters. Default value is `["*ClassName*", "*class_name*"]`. See [Class Name Detection in JavaScript and TypeScript](#class-name-detection-in-javascript-and-typescript) for examples.
| `diagnosticIgnoredClassNames`           | Class names excluded from missing-definition and missing-reference diagnostics. Names may omit the leading `.` and use `*` as a wildcard. Default value is `[]`.
| `enableDefinitionCodeLens`              | Whether to enable CSS class name definition code lens, which will show class name definition count. Default value is `false`.
| `enableReferenceCodeLens`               | Whether to enable CSS class name reference code lens, which will show class name reference count. Default value is `false`.
| `enableGlobalEmbeddedCSS`               | If your HTML codes contain imported CSS or embedded CSS fragments which should be shared across whole workspace, set this option to `true`. Default value is `false`.
| `disableOwnCSSVariableCompletion`       | Whether to disable css variable completion within a single css document, to make it not repeat with vscode itself generated completions. Note set it to `true` will also disable css variable completion within functions like `color-mix()`, and css variable value preview in completion list. Default value is `false`.


## Why started this project

I'm a heavy CSS developer, I have tried [vscode-css-peek](https://github.com/pranaygp/vscode-css-peek/tree/master/client) in 2019, but I found it eats so much CPU & memory. E.g., one of my project has 280 CSS files, includes 6 MB codes. On my MacBook Pro, it needs 7s to load (1.3s to search files and 6s to parse), and uses 700 MB memory. Otherwise it keeps parsing files every time you input a character, if CSS document is more than 100 KB, CPU usage will keep high when inputting.

Later on my vocation I decided to implement a new css parser, as a result I created a new extension. The CSS parser is very simple and cares about only the plugin should care, it's fast and very easy to extend. Now it costs about 0.8s to search files, and 0.5s to parse them. Memory usage in caching parsed results is only about 40 MB.

By the same parser, finding definitions, completions, references, hover are simply implemented.


## Stress Test & Performance

I loaded 100 MB (0.9 M declarations, 2.8 M lines) CSS files for stress test, it took 8s to parse them, and used about 850 MB memory. After 1 minute, the memory usage fell back to 550 MB. Searching definitions across all 0.9 M declarations cost about 50ms, searching workspace symbols cost about 500ms, and searching completions cost about 230ms.

My environment is Win10, MacBook Pro 2014 version, with power on.



## Plans & More

This plugin has simple and clean codes after version 2.0, I hope it can grow and serve more frontend developers.

So please give your feedback, thanks.



## FAQ

### Not work with taiwindcss?

taiwindcss doesn't have any built css files included in it's npm package, so if the CSS Navigation service for taiwindcss not work, you should include the final built css files, like `dist/styles.css`, to option `alwaysIncludeGlobPatterns`.


### Should I reload this plugin after changed settings, or modified files?

No need to, this plugin will automatically restart after settings get changed, and reload the changed files after they get changed on VSCode or disk.

But if an imported file is out of current workspace, change it outside of VSCode will cause this plugin can't detect and re-load it. You may simply open it in VSCode to make current plugin can track it.


### In embedded style content of ts or js files, input `--` can't cause css variable completions trigger

This is vscode mechanism: In a ts or js file, only inputting letters can cause completions trigger, so you need to input a letter additionally like: `--v`.


### I get repetitive completion items

This plugin itself will never generate repetitive completion items, but it would be normal that completions items generated by other plugins repeat with this plugin.

A frequently happened problem is css variable completion repetition -- vscode has provided css variable completion within each single css files, so you will found they get repetitive with current plugin provided.
But this can be avoid by simply set `disableOwnCSSVariableCompletion` to `false`.


### In finding reference result, I got the same selector at where I started to find references from

From v2.3.8, this plugin will exclude the selector where you started to find references from.
But VSCode built in CSS features would still provide references which will include it.
We are still looking for a way to exclude it, see https://github.com/pucelle/vscode-css-navigation/issues/102


### Can I change definition order to make Sass files are always come before CSS files?

No, VSCode always sort the definition results, seems in name order. If you don't like duplicate css definitions, you can remove the `css` in `activeCSSFileExtensions` option.

There is a `ignoreFilesBy` option, you may specify to ignore css files listed in your `.gitignore`.


### I get only partial of all definitions

Firstly this plugin will search definitions within current document and all imported files, if found, will stop searching;
if nothing found, will search across whole workspace folder.


### Can't get definitions across all workspace folders when there are multiple workspace folders in a project

By default, definition searching is **limited in the same workspace folder**, that means when you choose `Go to definition` in a html file, the definitions you got are always come from the same workspace folder where the html file in. Searching references, completions also works like this.

If you have more than one folders in your workspace, and you definitely need to find definitions across them, set `searchAcrossWorkspaceFolders` to `true`.


### Missed some workspace symbols

Workspace symbols are always come from multiple workspace folders, but for each workspace folder, you need to open at least one HTML or CSS file to **activate** it (vscode mechanism), then will return results belong to it.

Set `searchAcrossWorkspaceFolders` to `true` will also activate services for all workspace folders as soon as possible, then you will get full workspace symbols always.


### How the extension find selectors?

This extension only compares the last **class / id / tag** part of a selector.

So when you are trying to find definitions for `class="class1"`, these selectors will match: `p .class1`, `p.class1`,  `.class2.class1`, `.class1:hover`.


## License

MIT
