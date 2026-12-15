# Vim Textbox for Brave

1. Open `brave://extensions` in Brave and turn on **Developer mode**.
2. Click **Load unpacked** and select this `vim-textbox` folder.
3. Reload any web pages that were already open.

Click or tab into a textbox and type as usual in Insert mode. Press **Escape** to enter Normal mode, which shows a steady block caret on supported versions of Brave. Press **Escape** again to leave the field. Escape first cancels a pending command or exits Visual mode, when applicable. Refocusing a field starts a new Insert session.

| Keys | Action |
| --- | --- |
| `h`, `j`, `k`, `l` or arrow keys | Move left, down, up, or right |
| `w`, `b`, `e`, `ge` | Move by word starts or ends. Uppercase variants use whitespace-delimited words. |
| `0`, `^`, `$`, `g_`, `\|` | Move within the line, including to a counted column |
| `gg`, `G` | Move to the first or last line. Prefix either with a line number to go there. |
| `f{char}`, `F{char}`, `t{char}`, `T{char}`, `;`, `,` | Find a character on the current line and repeat the find in either direction |
| `%`, `(`, `)`, `{`, `}` | Jump by matching brackets, sentences, or paragraphs |
| `i`, `a`, `I`, `A`, `o`, `O`, `gi` | Enter Insert mode or open a line in a multiline field |
| `v`, `V` | Select characters or whole lines in Visual mode |
| `d`, `c`, `y` | Delete, change, or yank using a motion, text object, or Visual selection. Repeat the operator for a whole line. |
| `x`, `X`, `s`, `S`, `D`, `C`, `Y` | Delete or substitute characters, change a line, delete or change to end of line, or yank a line |
| `p`, `P`, `"a`, `Ctrl+r` in Insert mode | Put text, choose a named register, or insert a register’s contents |
| `>`, `<`, `=`, `gu`, `gU`, `g~`, `g?`, `gq`, `gw` | Indent, align indentation, change case, apply ROT13, or reflow text |
| `r`, `R`, `~`, `J`, `gJ`, `Ctrl+a`, `Ctrl+x` | Replace text, toggle case, join lines, and increment or decrement numbers |
| `.`, `u`, `Ctrl+r` in Normal mode | Repeat the last supported change, undo, or redo |
| `ma`, `` `a ``, `'a` | Set a mark and jump to its character or line |
| `qa`, `q`, `@a`, `@@` | Record a macro, stop recording, play the macro, or run the last macro again |
| `/`, `?`, `n`, `N`, `*`, `#` | Search for literal text and move among matches |
| `:12`, `:d`, `:y`, `:j`, `:%sort`, `:%s/old/new/g` | Go to a line or run one of the supported Ex commands |

Combine operators and motions with commands such as `dw`, `c$`, `yG`, and `2d3w`. Text objects include words (`iw`, `aw`), quotes (`i"`, `a'`), brackets (`i(`, `a{`), sentences (`is`, `as`), paragraphs (`ip`, `ap`), and tag pairs (`it`, `at`).

The system clipboard is the default register, like Vim’s `clipboard=unnamedplus`. Yank, delete, and change copy their text there, and `p` and `P` read the current clipboard. Use `"+` to name the clipboard explicitly, `"a` for a private register, or `"_` to discard deleted text. A trailing newline on the clipboard denotes linewise text. Allow Brave’s clipboard permissions when prompted after updating.

Vim Textbox follows the focused editor on websites, including within iframes and web components. It supports text, search, telephone, URL and password inputs, textareas, `contenteditable` editors, editable documents, and editors that expose their text and selection through `EditContext`. Vertical motions follow line breaks in the text.

Email and number inputs have limited support because Brave keeps their caret position private. Escape enters Normal mode and then blurs on the next press. The arrow keys still move the native caret, and `i` returns to typing. Editors with private text and selection models may need their own Vim support.

For local HTML pages, enable **Allow access to file URLs** in the extension’s Details page. Brave’s address bar and internal pages are outside the extension’s reach.

The extension edits the focused field and uses its browser undo history. Its Ex commands are limited to the commands shown above plus undo and redo. Full Vim compatibility would require Vim itself, including for blockwise Visual mode, Vimscript, plugins, and file or window commands. Internal registers and macros are kept in memory per page frame. Password fields support motions and edits, while their contents are excluded from the clipboard, internal registers, macro recording, and search.

## Using Vimium C alongside Vim Textbox

Vimium C also handles Escape in focused text fields and can intercept the following motion keys. Add this line to **Custom key mappings** in Vimium C and save. It remaps Escape inside Vimium C’s Insert mode only, so Vim Textbox can handle the actual Escape key. [Vimium C’s per-mode mapping guide](https://github.com/gdh1995/vimium-c/wiki/Use-in-another-keyboard-layout#per-mode-mapkey)

```text
mapKey <esc:i> <f13>
```
