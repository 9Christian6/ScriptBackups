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

The extension runs on HTTP and HTTPS pages. It supports text, search, telephone and URL inputs, textareas, and ordinary `contenteditable` editors. Vertical motions follow line breaks in the text. Browser-managed fields such as password and email inputs keep their usual behavior.
