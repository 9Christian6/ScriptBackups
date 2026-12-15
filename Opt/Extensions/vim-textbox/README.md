# Vim Textbox for Brave

1. Open `brave://extensions` in Brave and turn on **Developer mode**.
2. Click **Load unpacked** and select this `vim-textbox` folder.
3. Reload any web pages that were already open.

Click or tab into a textbox and type as usual in Insert mode. Press **Escape** to enter Normal mode. Press **Escape** in Normal mode to leave the field. From Visual mode, Escape first returns to Normal mode. Refocusing a field starts a new Insert session.

| Keys | Action |
| --- | --- |
| `h`, `j`, `k`, `l` or arrow keys | Move left, down, up, or right |
| `w`, `b`, `e` | Move by word starts or ends. Uppercase variants use whitespace-delimited words. |
| `0`, `^`, `$` | Move to the start, first nonblank character, or end of the line |
| `gg`, `G` | Move to the first or last line. Prefix either with a line number to go there. |
| `f{char}`, `F{char}`, `t{char}`, `T{char}` | Find a character forward or backward on the current line, landing on it with `f`/`F` or next to it with `t`/`T` |
| `i`, `a`, `I`, `A` | Insert at the caret, after it, at the first nonblank character, or at line end |
| `v` | Toggle characterwise Visual mode and select text with motions |
| `x` | Delete a character or the Visual selection |
| `d`, `c` in Visual mode | Delete the selection or delete it and enter Insert mode |
| `u`, `Ctrl+r` | Use the field’s native undo and redo history |

Counts work with motions such as `3w`, `2j`, and `2fa`, and with `x` in Normal mode. Tab and standard browser shortcuts remain available.

Vim Textbox follows the focused editor on websites, including within iframes and web components. It supports text, search, telephone, URL and password inputs, textareas, `contenteditable` editors, editable documents, and editors that expose their text and selection through `EditContext`. Vertical motions follow line breaks in the text.

Email and number inputs have limited support because Brave keeps their caret position private. Escape enters Normal mode and then blurs on the next press. The arrow keys still move the native caret, and `i` returns to typing. Editors with private text and selection models may need their own Vim support.

For local HTML pages, enable **Allow access to file URLs** in the extension’s Details page. Brave’s address bar and internal pages are outside the extension’s reach.

## Using Vimium C alongside Vim Textbox

Vimium C also handles Escape in focused text fields and can intercept the following motion keys. Add this line to **Custom key mappings** in Vimium C and save. It remaps Escape inside Vimium C’s Insert mode only, so Vim Textbox can handle the actual Escape key. [Vimium C’s per-mode mapping guide](https://github.com/gdh1995/vimium-c/wiki/Use-in-another-keyboard-layout#per-mode-mapkey)

```text
mapKey <esc:i> <f13>
```
