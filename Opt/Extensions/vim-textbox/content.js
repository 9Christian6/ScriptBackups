(() => {
  "use strict";

  const limitedInputTypes = new Set(["email", "number"]);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const motions = new Set(["h", "j", "k", "l", "w", "b", "e", "W", "B", "E", "ge", "gE",
    "0", "^", "$", "g_", "gg", "G", "f", "F", "t", "T", ";", ",", "%", "+", "-", "_", "|",
    "(", ")", "{", "}", "n", "N", "*", "#"]);
  const operators = new Set(["d", "c", "y", ">", "<", "=", "gu", "gU", "g~", "g?", "gq", "gw"]);
  const findKeys = new Set(["f", "F", "t", "T"]);
  const insertionKeys = new Set(["i", "a", "I", "A", "o", "O", "gi"]);
  const editingKeys = new Set(["Backspace", "Delete", "Enter"]);
  const motionKeys = new Map([
    ["ArrowLeft", "h"], ["ArrowDown", "j"], ["ArrowUp", "k"], ["ArrowRight", "l"],
    ["Home", "0"], ["End", "$"], ["Backspace", "h"], ["Enter", "+"], [" ", "l"],
  ]);
  const consumedKeys = new Set();
  const registers = new Map();
  const macros = new Map();
  let latestMacro;
  let latestSearch;
  let caretStyle;
  let state;

  function focusedEditor() {
    let active = document.activeElement;
    while (active instanceof HTMLElement) {
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        if (active.matches(":disabled, [readonly]")) return null;
        if (active.selectionStart !== null) return { editor: active, active, kind: "field" };
        if (limitedInputTypes.has(active.type)) return { editor: active, active, kind: "limited" };
        return null;
      }
      const root = active.shadowRoot ?? chrome.dom?.openOrClosedShadowRoot(active);
      if (!root?.activeElement) break;
      active = root.activeElement;
    }
    if (!(active instanceof HTMLElement)) return null;
    if (active.editContext) return { editor: active, active, kind: "context" };
    if (!active.isContentEditable) return null;
    if (document.designMode === "on" && active.getRootNode() === document) {
      return document.body.contains(document.getSelection()?.focusNode)
        ? { editor: document.body, active, kind: "document" } : null;
    }
    let editor = active;
    while (editor.parentElement?.isContentEditable) editor = editor.parentElement;
    return { editor, active, kind: "rich" };
  }

  function pathIncludes(path, node) {
    while (node) {
      if (path.includes(node)) return true;
      node = node.getRootNode().host;
    }
    return false;
  }

  function resetEditor() {
    restoreCaret();
    state?.prompt?.host.remove();
    state = undefined;
  }

  function extensionActive() {
    if (chrome.runtime?.id) return true;
    // Reloading an extension leaves its previous event listeners in open tabs.
    consumedKeys.clear();
    resetEditor();
    return false;
  }

  function restoreCaret() {
    if (!caretStyle) return;
    const { editor, values } = caretStyle;
    for (const [property, value, priority, applied] of values) {
      if (editor.style.getPropertyValue(property) !== applied ||
          editor.style.getPropertyPriority(property) !== "important") continue;
      if (value) editor.style.setProperty(property, value, priority);
      else editor.style.removeProperty(property);
    }
    caretStyle = undefined;
  }

  function setMode(mode) {
    state.mode = mode;
    if (mode === "normal" || mode === "replace") {
      if (caretStyle) return;
      const editor = state.active;
      const properties = [["caret-shape", "block"], ["caret-animation", "manual"]];
      const values = properties.map(([property, value]) => [
        property, editor.style.getPropertyValue(property), editor.style.getPropertyPriority(property), value,
      ]);
      for (const [property, value] of properties) editor.style.setProperty(property, value, "important");
      caretStyle = { editor, values };
    } else {
      restoreCaret();
    }
  }

  function onEditorBlur(event) {
    if (event.currentTarget === state?.active) resetEditor();
  }

  function fieldSnapshot(editor) {
    const { selectionStart, selectionEnd, selectionDirection } = editor;
    return {
      text: editor.value,
      caret: selectionDirection === "backward" ? selectionStart : selectionEnd,
      private: editor.type === "password",
      select(anchor, focus = anchor) {
        editor.setSelectionRange(Math.min(anchor, focus), Math.max(anchor, focus),
          anchor > focus ? "backward" : "forward");
      },
    };
  }

  function contextSnapshot(context) {
    let { selectionStart, selectionEnd } = context;
    function update(start, end) {
      context.dispatchEvent(new TextUpdateEvent("textupdate", {
        updateRangeStart: start,
        updateRangeEnd: end,
        text: "",
        selectionStart,
        selectionEnd,
      }));
    }
    return {
      text: context.text,
      caret: selectionEnd,
      select(anchor, focus = anchor) {
        selectionStart = anchor;
        selectionEnd = focus;
        context.updateSelection(anchor, focus);
        update(focus, focus);
      },
      replace(start, end, text) {
        context.updateText(start, end, text);
        selectionStart = selectionEnd = start + text.length;
        context.updateSelection(selectionStart, selectionEnd);
        context.dispatchEvent(new TextUpdateEvent("textupdate", {
          updateRangeStart: start, updateRangeEnd: end, text, selectionStart, selectionEnd,
        }));
      },
    };
  }

  function richSnapshot(editor) {
    const root = editor.getRootNode();
    const selection = root.getSelection();
    const spans = [];
    let text = "";
    let pendingBreak;

    function finishLine(nextStart) {
      if (pendingBreak && (pendingBreak.force || text && !text.endsWith("\n"))) {
        spans.push({ offset: text.length, length: 1, start: pendingBreak.point, end: nextStart });
        text += "\n";
      }
      pendingBreak = null;
    }

    function append(value, start, end) {
      if (!value) return;
      finishLine(start);
      spans.push({ offset: text.length, length: value.length, start, end });
      text += value;
    }

    function walk(parent) {
      for (const [index, node] of Array.from(parent.childNodes).entries()) {
        if (node.nodeType === Node.TEXT_NODE) {
          append(node.data, [node, 0], [node, node.length]);
          continue;
        }
        if (!(node instanceof HTMLElement) || node.matches("script, style, template")) continue;
        const display = getComputedStyle(node).display;
        if (display === "none") continue;
        if (!node.isContentEditable || node.matches("img, input, textarea, iframe")) {
          append("\uFFFC", [parent, index], [parent, index + 1]);
          continue;
        }
        if (node.tagName === "BR") {
          // Chromium adds a trailing BR to keep an empty last line editable.
          if (node.nextSibling) append("\n", [parent, index], [parent, index + 1]);
          continue;
        }
        const block = /^(block|flow-root|flex|grid|list-item|table)/.test(display);
        const emptyLine = block && (node.childNodes.length === 0 ||
          node.childNodes.length === 1 && node.firstChild.nodeName === "BR");
        if (block) pendingBreak ??= { point: [parent, index], force: false };
        if (emptyLine) finishLine([node, 0]);
        else walk(node);
        if (block) pendingBreak = {
          point: [node, emptyLine ? 0 : node.childNodes.length],
          force: emptyLine,
        };
      }
    }

    walk(editor);

    function point(offset) {
      const span = spans.find(item => offset < item.offset + item.length);
      if (!span) return spans.at(-1)?.end ?? [editor, 0];
      const [node, start] = span.start;
      return node.nodeType === Node.TEXT_NODE ? [node, start + offset - span.offset] : span.start;
    }

    function offsetFor(node, offset) {
      if (!node || !editor.contains(node)) return 0;
      const textSpan = node.nodeType === Node.TEXT_NODE && spans.find(span => span.start[0] === node);
      if (textSpan) return textSpan.offset + offset;
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const next = spans.find(span => range.comparePoint(...span.start) >= 0);
      return next?.offset ?? text.length;
    }

    return {
      text,
      caret: offsetFor(selection.focusNode, selection.focusOffset),
      select(anchor, focus = anchor) {
        selection.setBaseAndExtent(...point(anchor), ...point(focus));
      },
    };
  }

  function textModel(text) {
    const graphemes = segmenter.segment(text);
    const lineStart = at => at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
    const lineEnd = at => {
      const newline = text.indexOf("\n", at);
      return newline === -1 ? text.length : newline;
    };
    const next = at => {
      const unit = graphemes.containing(at);
      return unit ? unit.index + unit.segment.length : text.length;
    };
    const previous = at => graphemes.containing(at - 1)?.index ?? 0;
    const normal = at => at > lineStart(at) && at === lineEnd(at) ? previous(at) : at;
    return { text, graphemes, lineStart, lineEnd, next, previous, normal };
  }

  function wordMotion(model, at, key, count) {
    const { text, graphemes, next, previous } = model;
    const kind = index => vimOperations.wordKind(model, index, key === key.toUpperCase());
    for (let step = 0; step < count; step++) {
      const origin = at;
      if (key.toLowerCase() === "b") {
        at = previous(at);
        while (at > 0 && !kind(at)) at = previous(at);
        while (at > 0 && kind(previous(at)) === kind(at)) at = previous(at);
      } else if (key.toLowerCase() === "e") {
        at = next(at);
        while (at < text.length && !kind(at)) at = next(at);
        while (at < text.length && kind(at) === kind(next(at))) at = next(at);
      } else {
        const startKind = kind(at);
        while (at < text.length && startKind && kind(at) === startKind) at = next(at);
        while (at < text.length && !kind(at)) at = next(at);
      }
      if (at === origin) break;
    }
    return at;
  }

  function motion(model, at, key, count, argument, operating = false) {
    const { text, graphemes, lineStart, lineEnd, next, previous } = model;
    const start = lineStart(at);
    const end = lineEnd(at);
    const times = count || 1;
    if ("wbeWBE".includes(key)) return wordMotion(model, at, key, times);
    if (key === "0") return start;
    if (key === "^") return start + Math.max(0, text.slice(start, end).search(/\S/u));
    if (key === "|") return Math.min(end, start + times - 1);
    if (key === "ge" || key === "gE") {
      let target = at;
      const kind = offset => vimOperations.wordKind(model, offset, key === "gE");
      for (let i = 0; i < times && target > 0; i++) {
        const current = kind(target);
        if (current) while (target > 0 && kind(target) === current) target = previous(target);
        while (target > 0 && !kind(target)) target = previous(target);
      }
      return target;
    }
    if (key === "$" || key === "g_") {
      let endOfLine = end;
      for (let i = 1; i < times && endOfLine < text.length; i++) endOfLine = lineEnd(endOfLine + 1);
      if (key === "$") return endOfLine;
      const row = lineStart(endOfLine);
      return row + Math.max(0, text.slice(row, endOfLine).trimEnd().length - 1);
    }
    if (key === "gg" || key === "G") {
      if (!count) return key === "gg" ? 0 : lineStart(text.length);
      let line = 0;
      for (let i = 1; i < count && lineEnd(line) < text.length; i++) line = lineEnd(line) + 1;
      return line;
    }
    if (key === "h" || key === "l") {
      for (let i = 0; i < times; i++) {
        if (key === "h" && at > start) at = previous(at);
        else if (key === "l" && at < end && (operating || next(at) < end)) at = next(at);
        else break;
      }
      return at;
    }
    if (key === "+" || key === "-" || key === "_") {
      const steps = key === "_" ? times - 1 : times;
      const target = steps ? motion(model, at, key === "-" ? "k" : "j", steps) : at;
      return motion(model, target, "^");
    }
    if (key === "j" || key === "k") {
      state.column ??= at - start;
      let line = start;
      for (let i = 0; i < times; i++) {
        if (key === "j" && lineEnd(line) < text.length) line = lineEnd(line) + 1;
        else if (key === "k" && line > 0) line = lineStart(line - 1);
        else break;
      }
      const target = Math.min(line + state.column, lineEnd(line));
      return target === lineEnd(line) ? target : graphemes.containing(target).index;
    }
    if (key === "%") {
      if (count) {
        const rows = text.split("\n");
        const line = Math.max(1, Math.ceil(rows.length * Math.min(count, 100) / 100));
        return motion(model, at, "gg", line);
      }
      return vimOperations.matchBracket(text, at, end);
    }
    if (["(", ")", "{", "}"].includes(key)) {
      const pattern = key === "(" || key === ")" ? /[.!?]+["')\]]*\s+/g : /\n[ \t]*\n/g;
      const offsets = [0, ...Array.from(text.matchAll(pattern), item => item.index + item[0].length), text.length];
      const backwards = key === "(" || key === "{";
      const steps = backwards ? offsets.filter(offset => offset < at).reverse() : offsets.filter(offset => offset > at);
      return steps[Math.min(times, steps.length) - 1] ?? at;
    }
    if (key === ";" || key === ",") {
      if (!state.find) return null;
      const same = key === ";" ? state.find.key : { f: "F", F: "f", t: "T", T: "t" }[state.find.key];
      return motion(model, at, same, times, state.find.argument, operating);
    }
    if (["n", "N", "*", "#"].includes(key)) return searchMotion(model, at, key, times);
    const forward = key === "f" || key === "t";
    let found = at;
    for (let i = 0; i < times; i++) {
      do {
        const candidate = forward ? next(found) : previous(found);
        if (candidate === found || candidate < start || candidate >= end) return null;
        found = candidate;
      } while (graphemes.containing(found).segment !== argument);
    }
    if (key === "t") return previous(found);
    if (key === "T") return next(found);
    return found;
  }

  function consume(event) {
    consumedKeys.add(event.code || event.key);
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function snapshotFor(editor, kind) {
    if (kind === "field") return fieldSnapshot(editor);
    if (kind === "context") return contextSnapshot(editor.editContext);
    return richSnapshot(editor);
  }

  function replace(snapshot, start, end, value) {
    if (start === end && !value) return;
    if (snapshot.replace) {
      snapshot.replace(start, end, value);
    } else {
      snapshot.select(start, end);
      if (value) document.execCommand("insertText", false, value);
      else document.execCommand("delete");
    }
  }

  function moveTo(offset, normal = true) {
    const snapshot = snapshotFor(state.editor, state.kind);
    const at = Math.max(0, Math.min(offset, snapshot.text.length));
    snapshot.select(normal ? textModel(snapshot.text).normal(at) : at);
  }

  function visualRange(model) {
    if (state.visualLine) return vimOperations.lines(model, state.anchor, state.cursor);
    return {
      start: Math.min(state.anchor, state.cursor),
      end: model.next(Math.max(state.anchor, state.cursor)),
    };
  }

  function selectMotion(snapshot, model, at) {
    if (state.mode !== "visual") {
      snapshot.select(at);
      return;
    }
    state.cursor = at;
    const { start, end, linewise } = visualRange(model);
    const boundary = linewise && end < model.text.length ? end + 1 : end;
    if (state.anchor <= at) snapshot.select(start, boundary);
    else snapshot.select(boundary, start);
  }

  function isClipboardRegister(name) {
    return !name || name === '"' || name === "+";
  }

  async function requestClipboard(action, text) {
    try {
      const result = await chrome.runtime.sendMessage({ target: "clipboard-worker", action, text });
      if (result?.ok) return result;
    } catch {
      // This can also happen in a tab whose content script predates a reload.
    }
    console.warn("Vim Textbox could not access the system clipboard.");
  }

  function readRegister(name, apply) {
    if (!isClipboardRegister(name)) {
      const value = registers.get(name.toLowerCase());
      if (value) apply(value, snapshotFor(state.editor, state.kind));
      return;
    }

    const session = state;
    const mode = session.mode;
    const read = async () => {
      if (state !== session || session.mode !== mode) return;
      const before = snapshotFor(session.editor, session.kind);
      const anchor = session.anchor;
      const cursor = session.cursor;
      const result = await requestClipboard("read");
      if (!result?.text || state !== session || session.mode !== mode ||
          session.anchor !== anchor || session.cursor !== cursor) return;
      const after = snapshotFor(session.editor, session.kind);
      if (after.text !== before.text || after.caret !== before.caret) return;
      const text = result.text.replace(/\r\n?/g, "\n");
      const linewise = text.endsWith("\n");
      apply({ text: linewise ? text.slice(0, -1) : text, linewise }, after);
    };
    const pending = session.clipboardRead ? session.clipboardRead.then(read) : read();
    session.clipboardRead = pending.catch(() => {});
    const task = session.clipboardRead;
    void task.then(() => {
      if (session.clipboardRead === task) session.clipboardRead = undefined;
    });
  }

  function storeRegister(snapshot, name, value, operator) {
    if (snapshot.private || name === "_" || !value.text && !value.linewise) return;
    if (isClipboardRegister(name)) {
      void requestClipboard("write", value.text + (value.linewise ? "\n" : ""));
    }
    if (name && /^[a-zA-Z]$/.test(name)) {
      const lower = name.toLowerCase();
      const previous = registers.get(lower);
      registers.set(lower, previous && name !== lower ? {
        text: previous.text + (previous.linewise ? "\n" : "") + value.text,
        linewise: value.linewise,
      } : value);
      return;
    }
    if (operator === "y") {
      registers.set("0", value);
    } else if (value.linewise || value.text.includes("\n")) {
      for (let i = 9; i > 1; i--) {
        const previous = registers.get(String(i - 1));
        if (previous) registers.set(String(i), previous);
        else registers.delete(String(i));
      }
      registers.set("1", value);
    } else {
      registers.set("-", value);
    }
  }

  function beginInsert(command, at) {
    setMode("insert");
    const snapshot = snapshotFor(state.editor, state.kind);
    at = Math.min(at, snapshot.text.length);
    state.inserting = { command, at, before: snapshot.private ? null : snapshot.text };
    snapshot.select(at);
  }

  function finishInsert(snapshot) {
    const insert = state.inserting;
    state.inserting = undefined;
    if (!insert || snapshot.private || insert.before === null) return snapshot.caret;
    const { before, at, command } = insert;
    const text = snapshot.text;
    const suffix = before.slice(at);
    const end = text.length - suffix.length;
    if (end < at || !text.startsWith(before.slice(0, at)) || !text.endsWith(suffix)) {
      return snapshot.caret;
    }
    const inserted = text.slice(at, end);
    if (state.recording && !state.macroDepth) state.recording.keys.push({ inserted });
    if (inserted || command.operator || command.name === "o" || command.name === "O") {
      state.lastChange = { ...command, inserted };
    }
    if (inserted && command.name !== "operator" && command.count > 1) {
      const extra = inserted.repeat(command.count - 1);
      replace(snapshot, end, end, extra);
      return end + extra.length;
    }
    return snapshot.caret;
  }

  function applyOperator(snapshot, model, range, command) {
    const { start, end, linewise } = range;
    const { operator } = command;
    const text = model.text.slice(start, end);
    if (["d", "c", "y"].includes(operator)) {
      storeRegister(snapshot, command.register, { text, linewise }, operator);
    }
    if (state.mode === "visual") setMode("normal");
    if (operator === "y") {
      snapshot.select(model.normal(start));
      return;
    }
    if (operator === "c" || operator === "d") {
      let from = start;
      let to = end;
      if (operator === "d" && linewise) {
        if (to < model.text.length) to++;
        else if (from > 0) from--;
      }
      if (operator === "c" && linewise) {
        from += text.match(/^[ \t]*/)[0].length;
      }
      if (operator === "c" && command.inserted !== undefined) {
        replace(snapshot, from, to, command.inserted);
        moveTo(textModel(command.inserted).previous(command.inserted.length) + from);
      } else {
        replace(snapshot, from, to, "");
        if (operator === "c") beginInsert(command, from);
        else {
          if (linewise) {
            const current = snapshotFor(state.editor, state.kind);
            const latest = textModel(current.text);
            moveTo(motion(latest, Math.min(from, latest.text.length), "^"));
          } else {
            moveTo(from);
          }
          if (from !== to) state.lastChange = command;
        }
      }
      return;
    }
    const wholeLine = [">", "<", "=", "gq", "gw"].includes(operator);
    const affected = wholeLine ? vimOperations.lines(model, start, model.previous(end)) : range;
    const original = model.text.slice(affected.start, affected.end);
    if (original.includes("\uFFFC")) return;
    const replacement = vimOperations.transform(original, operator);
    if (original !== replacement) {
      replace(snapshot, affected.start, affected.end, replacement);
      state.lastChange = command;
    }
    moveTo(affected.start);
  }

  function rangeFor(model, at, command) {
    const { motion: key, argument, object, count = 1, operator } = command;
    if (object) return vimOperations.textObject(model, at, key, count, object === "a");
    if (key === "visual") {
      if (state.mode === "visual") {
        const range = visualRange(model);
        command.visualWidth = range.end - range.start;
        command.visualHeight = range.linewise ? model.text.slice(range.start, range.end).split("\n").length : 0;
        return range;
      }
      return command.visualHeight ? vimOperations.lines(model, at, at, command.visualHeight)
        : { start: at, end: Math.min(model.text.length, at + command.visualWidth) };
    }
    if (key === "line") return vimOperations.lines(model, at, at, count);
    if (key === "`" || key === "'") {
      const mark = state.marks?.get(argument);
      if (mark === undefined) return null;
      const target = Math.min(mark, model.text.length);
      return key === "'" ? vimOperations.lines(model, at, target)
        : vimOperations.operatorMotion(model, at, target, key);
    }
    if (key === "x" || key === "X") {
      let target = at;
      const limit = key === "x" ? model.lineEnd(at) : model.lineStart(at);
      for (let i = 0; i < count && target !== limit; i++) {
        target = key === "x" ? model.next(target) : model.previous(target);
      }
      return { start: Math.min(at, target), end: Math.max(at, target) };
    }
    if (operator === "c" && ["w", "W"].includes(key) && vimOperations.wordKind(model, at, key === "W")) {
      const { end } = vimOperations.word(model, at, key, count, false);
      return { start: at, end };
    }
    const motionCount = command.defaultCount ? 0 : count;
    const target = motion(model, at, key, motionCount, argument, true);
    if (target === null) return null;
    if (command.force === "V" || key === "%" && motionCount) return vimOperations.lines(model, at, target);
    const range = vimOperations.operatorMotion(model, at, target, key);
    if (command.force === "v" && range.linewise) {
      return { start: Math.min(at, target), end: Math.max(at, target) };
    }
    return range;
  }

  function put(snapshot, model, at, command, value) {
    const { name, count = 1 } = command;
    let start = at;
    let end = at;
    let insertion;
    if (state.mode === "visual") {
      const range = visualRange(model);
      ({ start, end } = range);
      insertion = value.linewise ? Array(count).fill(value.text).join("\n") : value.text.repeat(count);
      if (value.linewise && !range.linewise) insertion += "\n";
      setMode("normal");
    } else if (value.linewise) {
      const lines = Array(count).fill(value.text).join("\n");
      if (name === "P") {
        start = end = model.lineStart(at);
        insertion = lines + "\n";
      } else {
        start = end = model.lineEnd(at);
        insertion = "\n" + lines;
      }
    } else {
      if (name === "p" && at < model.lineEnd(at)) start = end = model.next(at);
      insertion = value.text.repeat(count);
    }
    replace(snapshot, start, end, insertion);
    if (value.linewise) moveTo(start + (insertion.startsWith("\n") ? 1 : 0));
    else moveTo(start + textModel(insertion).previous(insertion.length));
    state.lastChange = command;
  }

  function runCommand(command, snapshot, model, at) {
    const { name, count = 1 } = command;
    if (name === "operator") {
      const range = rangeFor(model, at, command);
      if (range && (range.start !== range.end || range.linewise || command.operator === "c")) {
        applyOperator(snapshot, model, range, command);
      }
    } else if (insertionKeys.has(name)) {
      const positions = { i: at, a: Math.min(model.next(at), model.lineEnd(at)),
        I: motion(model, at, "^"), A: model.lineEnd(at), gi: state.lastInsert ?? at };
      let target = positions[name];
      if (name === "o" || name === "O") {
        const line = model.text.slice(model.lineStart(at), model.lineEnd(at));
        const indent = line.match(/^[ \t]*/)[0];
        const above = name === "O";
        const offset = above ? model.lineStart(at) : model.lineEnd(at);
        replace(snapshot, offset, offset, above ? indent + "\n" : "\n" + indent);
        target = offset + indent.length + (above ? 0 : 1);
      }
      if (command.inserted !== undefined) {
        const current = snapshotFor(state.editor, state.kind);
        const insertion = command.inserted.repeat(count);
        replace(current, target, target, insertion);
        moveTo(target + textModel(insertion).previous(insertion.length));
      } else beginInsert(command, target);
    } else if (name === "p" || name === "P") {
      readRegister(command.register, (value, current) => {
        const updated = textModel(current.text);
        const position = state.mode === "visual" ? state.cursor : updated.normal(current.caret);
        put(current, updated, position, command, value);
      });
    } else if (name === "r" || name === "~") {
      const range = state.mode === "visual" ? visualRange(model)
        : rangeFor(model, at, { motion: "x", count });
      const value = model.text.slice(range.start, range.end);
      if (!value || value.includes("\uFFFC")) return;
      const replacement = name === "r" ? Array.from(model.graphemes)
        .filter(unit => unit.index >= range.start && unit.index < range.end)
        .map(unit => unit.segment === "\n" ? "\n" : command.argument).join("")
        : vimOperations.transform(value, "g~");
      setMode("normal");
      replace(snapshot, range.start, range.end, replacement);
      const offset = name === "~" ? range.start + replacement.length
        : range.start + textModel(replacement).previous(replacement.length);
      moveTo(offset);
      state.lastChange = command;
    } else if (name === "J" || name === "gJ") {
      const range = vimOperations.lines(model, at, at, Math.max(2, count));
      const text = model.text.slice(range.start, range.end);
      const joined = name === "J" ? text.replace(/[^\S\n]*\n[^\S\n]*/g, " ") : text.replaceAll("\n", "");
      if (joined === text || text.includes("\uFFFC")) return;
      replace(snapshot, range.start, range.end, joined);
      moveTo(model.lineEnd(at));
      state.lastChange = command;
    } else if (name === "increment") {
      const row = model.text.slice(model.lineStart(at), model.lineEnd(at));
      const position = at - model.lineStart(at);
      const match = Array.from(row.matchAll(/-?\d+/g)).find(item => item.index + item[0].length > position);
      if (!match) return;
      const start = model.lineStart(at) + match.index;
      const replacement = String(BigInt(match[0]) + BigInt(count * command.direction));
      replace(snapshot, start, start + match[0].length, replacement);
      moveTo(start + replacement.length - 1);
      state.lastChange = command;
    } else if (name === "replaceText") {
      const text = command.text.repeat(count);
      let end = at;
      for (const _ of textModel(text).graphemes) {
        if (end === model.lineEnd(at)) break;
        end = model.next(end);
      }
      replace(snapshot, at, end, text);
      moveTo(at + textModel(text).previous(text.length));
      state.lastChange = command;
    }
  }

  function clearPending() {
    state.count = 0;
    state.prefix = undefined;
    state.operator = undefined;
    state.object = undefined;
    state.register = undefined;
  }

  function exitInsert(snapshot) {
    if (state.replacing) {
      state.lastChange = { name: "replaceText", text: state.replacing };
      state.replacing = undefined;
    }
    const end = finishInsert(snapshot);
    const updated = snapshotFor(state.editor, state.kind);
    const model = textModel(updated.text);
    state.lastInsert = end;
    const target = end > model.lineStart(end) ? model.previous(end) : end;
    clearPending();
    setMode("normal");
    moveTo(target);
  }

  async function playMacro(name, count) {
    const keys = macros.get(name);
    if (!keys?.length || (state.macroDepth || 0) >= 20) return;
    const session = state;
    if (!session.macroDepth) session.macroBudget = 10000;
    session.macroDepth = (session.macroDepth || 0) + 1;
    latestMacro = name;
    try {
      for (let i = 0; i < count; i++) {
        for (const token of keys) {
          if (state !== session || session.macroBudget-- <= 0) return;
          const snapshot = snapshotFor(state.editor, state.kind);
          const model = textModel(snapshot.text);
          if (typeof token === "string" && state.mode !== "insert") {
            const nested = handleNormalKey(token, snapshot, model,
              state.mode === "visual" ? state.cursor : model.normal(snapshot.caret));
            if (nested) await nested;
            if (session.clipboardRead) await session.clipboardRead;
          } else if (typeof token === "object" && state.mode === "insert") {
            replace(snapshot, snapshot.caret, snapshot.caret, token.inserted);
            exitInsert(snapshotFor(state.editor, state.kind));
          }
        }
      }
    } finally {
      session.macroDepth--;
    }
  }

  function searchMotion(model, at, key, count) {
    if (state.editor.type === "password") return null;
    if (key === "*" || key === "#") {
      const { start, end } = vimOperations.word(model, at, "w", 1, false);
      const text = model.text.slice(start, end);
      if (!text.trim()) return null;
      latestSearch = { text, direction: key === "*" ? 1 : -1 };
      at = start;
    }
    if (!latestSearch) return null;
    const { text, direction } = latestSearch;
    const forward = direction * (key === "N" ? -1 : 1) > 0;
    let target = at;
    for (let i = 0; i < count; i++) {
      if (forward) {
        const after = model.text.indexOf(text, target + 1);
        target = after >= 0 ? after : model.text.indexOf(text);
      } else {
        const before = target > 0 ? model.text.lastIndexOf(text, target - 1) : -1;
        target = before >= 0 ? before : model.text.lastIndexOf(text);
      }
      if (target < 0) return null;
    }
    return target;
  }

  function openPrompt(prefix) {
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;inset:auto 10px 10px;z-index:2147483647;pointer-events:none";
    const text = document.createElement("div");
    text.style.cssText = "background:#191919;color:#fafafa;font:14px monospace;padding:8px;white-space:pre-wrap";
    text.textContent = prefix;
    host.attachShadow({ mode: "closed" }).append(text);
    document.documentElement.append(host);
    state.prompt = { host, text, prefix, value: "" };
  }

  function promptKey(event, snapshot, model, at) {
    const { key } = event;
    if (!["Escape", "Enter", "Backspace"].includes(key) && !graphemeKey(key)) return;
    consume(event);
    const prompt = state.prompt;
    if (key === "Escape" || key === "Enter") {
      prompt.host.remove();
      state.prompt = undefined;
      if (key === "Escape") return;
      if (prompt.prefix === ":") exCommand(prompt.value, snapshot, model, at);
      else {
        if (prompt.value) latestSearch = { text: prompt.value, direction: prompt.prefix === "/" ? 1 : -1 };
        const target = searchMotion(model, at, "n", 1);
        if (target !== null) selectMotion(snapshot, model, model.normal(target));
      }
    } else {
      prompt.value = key === "Backspace"
        ? prompt.value.slice(0, textModel(prompt.value).previous(prompt.value.length))
        : prompt.value + key;
      prompt.text.textContent = prompt.prefix + prompt.value;
    }
  }

  function exCommand(value, snapshot, model, at) {
    const input = value.trim();
    if (/^\d+$/.test(input)) {
      snapshot.select(model.normal(motion(model, at, "gg", Number(input))));
      return;
    }
    if (input === "undo" || input === "u" || input === "redo") {
      historyCommand(input === "redo" ? "Redo" : "Undo");
      return;
    }
    const basic = input.match(/^(%)?(d(?:elete)?|y(?:ank)?|j(?:oin)?|sort!?)$/);
    if (basic) {
      const wholeField = Boolean(basic[1]);
      if (basic[2].startsWith("sort")) {
        const range = wholeField ? vimOperations.lines(model, 0, model.text.length)
          : vimOperations.lines(model, at);
        const original = model.text.slice(range.start, range.end);
        const sorted = original.split("\n").sort();
        if (basic[2].endsWith("!")) sorted.reverse();
        const updated = sorted.join("\n");
        if (updated !== original && !original.includes("\uFFFC")) {
          replace(snapshot, range.start, range.end, updated);
          moveTo(range.start);
        }
      } else if (basic[2][0] === "j") {
        runCommand({ name: "J", count: wholeField ? model.text.split("\n").length : 2 },
          snapshot, model, wholeField ? 0 : at);
      } else {
        const command = { name: "operator", operator: basic[2][0], motion: "line" };
        const range = wholeField ? vimOperations.lines(model, 0, model.text.length)
          : vimOperations.lines(model, at);
        applyOperator(snapshot, model, range, command);
      }
      return;
    }
    const substitution = input.match(/^(%)?s\/((?:\\.|[^/])*)\/((?:\\.|[^/])*)\/(g?)$/);
    if (!substitution?.[2]) return;
    const [, full, search, replacement, global] = substitution;
    const { start, end } = full ? { start: 0, end: model.text.length } : vimOperations.lines(model, at);
    const original = model.text.slice(start, end);
    const needle = search.replaceAll("\\/", "/");
    const substitute = () => replacement.replaceAll("\\/", "/");
    const updated = global ? original.replaceAll(needle, substitute) : original.replace(needle, substitute);
    if (updated !== original && !original.includes("\uFFFC")) replace(snapshot, start, end, updated);
  }

  function handleNormalKey(key, snapshot, model, at) {
    const prefix = state.prefix;
    const register = state.register;
    const count = state.count || 1;
    const motionKey = motionKeys.get(key) ?? key;
    if (state.recording && !state.macroDepth) {
      if (key === "q" && !prefix && !state.operator) {
        const { name, keys } = state.recording;
        const lower = name.toLowerCase();
        macros.set(lower, name === lower ? keys : [...(macros.get(lower) ?? []), ...keys]);
        state.recording = undefined;
        clearPending();
        return;
      }
      state.recording.keys.push(key);
    }
    if (prefix === "q" || prefix === "@") {
      clearPending();
      if (snapshot.private) return;
      if (prefix === "q" && /^[a-zA-Z]$/.test(key) && !state.macroDepth) {
        state.recording = { name: key, keys: [] };
      } else if (prefix === "@") {
        return playMacro(key === "@" ? latestMacro : key.toLowerCase(), count);
      }
      return;
    }
    if (prefix === '"') {
      state.prefix = undefined;
      if (/^[a-zA-Z0-9"_+\-]$/.test(key)) state.register = key;
      return;
    }
    if (prefix === "m" || prefix === "`" || prefix === "'") {
      const pending = state.operator;
      clearPending();
      if (!/^[a-zA-Z]$/.test(key)) return;
      state.marks ??= new Map();
      if (prefix === "m") state.marks.set(key, at);
      else if (pending) {
        runCommand({ name: "operator", operator: pending.key, motion: prefix, argument: key, register },
          snapshot, model, at);
      } else if (state.marks.has(key)) {
        const mark = Math.min(state.marks.get(key), model.text.length);
        const target = prefix === "'" ? motion(model, mark, "^") : mark;
        selectMotion(snapshot, model, model.normal(target));
      }
      return;
    }
    if (!prefix && !state.object && (/^[1-9]$/.test(key) || key === "0" && state.count)) {
      state.count = Math.min(9999, state.count * 10 + Number(key));
      return;
    }
    if (!prefix && !state.object && ['"', "g", "r", "m", "`", "'", "q", "@", ...findKeys].includes(key)) {
      state.prefix = key;
      return;
    }
    state.prefix = undefined;
    if (prefix === "r") {
      clearPending();
      if (graphemeKey(key)) runCommand({ name: "r", argument: key, count }, snapshot, model, at);
      return;
    }
    const commandKey = prefix === "g" ? "g" + key : findKeys.has(prefix) ? prefix : motionKey;
    if (operators.has(commandKey) && !state.operator && !state.object) {
      if (state.mode === "visual") {
        clearPending();
        runCommand({ name: "operator", operator: commandKey, motion: "visual", register }, snapshot, model, at);
      } else {
        state.operator = { key: commandKey, count };
        state.count = 0;
      }
      return;
    }
    if (!state.object && (state.operator || state.mode === "visual") && ["i", "a"].includes(key)) {
      state.object = key;
      return;
    }
    if (state.operator && !state.object && ["v", "V"].includes(commandKey)) {
      state.operator.force = commandKey;
      return;
    }
    const { operator, object } = state;
    const explicit = state.count > 0 || operator?.count > 1;
    clearPending();
    if (commandKey !== "j" && commandKey !== "k") state.column = undefined;
    if (findKeys.has(prefix)) {
      if (!graphemeKey(key)) return;
      state.find = { key: prefix, argument: key };
    }
    if (operator) {
      const doubled = commandKey === operator.key || commandKey === operator.key.at(-1);
      if (!object && !doubled && !motions.has(commandKey)) return;
      runCommand({ name: "operator", operator: operator.key, motion: !object && doubled ? "line" : commandKey,
        argument: key, count: Math.min(9999, count * operator.count), register, object,
        defaultCount: !explicit, force: operator.force },
      snapshot, model, at);
      return;
    }
    if (object) {
      const range = vimOperations.textObject(model, at, commandKey, count, object === "a");
      if (range && range.start < range.end) {
        state.anchor = range.start;
        state.visualLine = range.linewise;
        selectMotion(snapshot, model, range.linewise ? range.end : model.previous(range.end));
      }
    } else if (motions.has(commandKey)) {
      const target = motion(model, at, commandKey, explicit ? count : 0, key);
      if (target !== null) selectMotion(snapshot, model, model.normal(target));
    } else if (commandKey === "v" || commandKey === "V") {
      const line = commandKey === "V";
      if (state.mode === "visual" && line === Boolean(state.visualLine)) setMode("normal");
      else {
        if (state.mode !== "visual") state.anchor = at;
        state.visualLine = line;
        setMode("visual");
      }
      selectMotion(snapshot, model, at);
    } else if (["x", "X", "s", "S", "D", "C", "Y", "Delete"].includes(commandKey)) {
      const operatorKey = commandKey === "Y" ? "y" : "sSC".includes(commandKey) ? "c" : "d";
      const move = state.mode === "visual" ? "visual" : { x: "x", Delete: "x", X: "X", s: "x",
        S: "line", D: "$", C: "$", Y: "line" }[commandKey];
      runCommand({ name: "operator", operator: operatorKey, motion: move, count, register }, snapshot, model, at);
    } else if (commandKey === "." && state.lastChange && state.mode === "normal") {
      const previous = state.lastChange;
      runCommand(explicit ? { ...previous, count, defaultCount: false } : { ...previous }, snapshot, model, at);
    } else if (commandKey === "u" && state.mode === "normal") {
      for (let i = 0; i < count && historyCommand("Undo"); i++) { /* native history */ }
    } else if (["/", "?", ":"].includes(commandKey) && !snapshot.private) {
      openPrompt(commandKey);
    } else if (commandKey === "R" && state.mode === "normal") {
      state.replacing = snapshot.private ? undefined : "";
      setMode("replace");
    } else if (["p", "P", "~", "J", "gJ"].includes(commandKey) ||
        insertionKeys.has(commandKey) && state.mode === "normal") {
      runCommand({ name: commandKey, count, register }, snapshot, model, at);
    }
  }

  function historyCommand(command) {
    if (state.kind === "context") {
      state.active.dispatchEvent(new InputEvent("beforeinput", {
        bubbles: true, cancelable: true, composed: true, inputType: "history" + command,
      }));
      return false;
    }
    return document.execCommand(command.toLowerCase());
  }

  function keydown(event) {
    if (!event.isTrusted || !extensionActive()) return;
    if (!event.repeat) consumedKeys.delete(event.code || event.key);
    if (event.isComposing || event.keyCode === 229) return;
    const focused = focusedEditor();
    if (!focused || !pathIncludes(event.composedPath(), focused.active)) return;
    const { editor, active, kind } = focused;
    if (state?.active !== active || state.editor !== editor) {
      resetEditor();
      state = { editor, active, kind, mode: "insert", count: 0 };
      active.addEventListener("blur", onEditorBlur, { once: true });
    }
    const vimEscape = event.ctrlKey && event.key === "[" && !event.shiftKey;
    const key = vimEscape ? "Escape" : event.key;
    if (event.altKey || event.metaKey || event.getModifierState("AltGraph")) return;
    if (event.ctrlKey && !vimEscape) {
      if (state.mode === "insert" && key === "r" && !event.shiftKey && kind !== "limited") {
        consume(event);
        state.insertRegister = true;
      } else if (state.mode === "normal" && key === "r" && !event.shiftKey) {
        consume(event);
        for (let i = 0, count = state.count || 1; i < count && historyCommand("Redo"); i++) { /* native history */ }
        clearPending();
      } else if (state.mode === "normal" && ["a", "x"].includes(key) && kind !== "limited" && !event.shiftKey) {
        consume(event);
        const snapshot = snapshotFor(editor, kind);
        const model = textModel(snapshot.text);
        runCommand({ name: "increment", count: state.count || 1, direction: key === "a" ? 1 : -1 },
          snapshot, model, model.normal(snapshot.caret));
        clearPending();
      }
      return;
    }

    if (state.insertRegister) {
      state.insertRegister = false;
      if (graphemeKey(key)) {
        consume(event);
        readRegister(key, (value, snapshot) => {
          replace(snapshot, snapshot.caret, snapshot.caret, value.text + (value.linewise ? "\n" : ""));
        });
        return;
      }
    }

    if (key === "Escape" && state.mode === "normal" && !state.prompt) {
      consume(event);
      if (event.repeat) return;
      if (state.operator || state.prefix || state.count || state.register) {
        clearPending();
        return;
      }
      active.blur();
      if (kind === "document") document.getSelection()?.removeAllRanges();
      resetEditor();
      return;
    }
    if (state.mode === "insert" && key !== "Escape") {
      if (key === "Backspace" && kind === "field" &&
          (editor.selectionStart > 0 || editor.selectionEnd > 0)) {
        // Use the browser's undoable deletion without letting page shortcuts swallow the key.
        consume(event);
        document.execCommand("delete");
      }
      return;
    }
    if (key !== "Escape" && !graphemeKey(key) && !motionKeys.has(key) && !editingKeys.has(key)) return;
    if (kind === "limited") {
      if (key === "Escape") {
        consume(event);
        if (!event.repeat) setMode("normal");
      } else if (graphemeKey(key) || editingKeys.has(key)) {
        consume(event);
        if (insertionKeys.has(key)) setMode("insert");
      }
      return;
    }

    const snapshot = snapshotFor(editor, kind);
    const model = textModel(snapshot.text);
    const at = state.mode === "visual" ? state.cursor : model.normal(snapshot.caret);
    if (state.prompt) {
      promptKey(event, snapshot, model, at);
      return;
    }
    if (state.mode === "replace" && key !== "Escape") {
      if (graphemeKey(key)) {
        consume(event);
        const caret = snapshot.caret;
        const end = model.text[caret] === "\n" ? caret : model.next(caret);
        replace(snapshot, caret, end, key);
        if (state.replacing !== undefined) state.replacing += key;
      } else if (state.replacing !== undefined) {
        state.replacing = undefined;
      }
      return;
    }
    consume(event);
    if (key === "Escape") {
      if (event.repeat) return;
      if (state.mode === "insert" || state.mode === "replace") {
        exitInsert(snapshot);
      } else {
        clearPending();
        setMode("normal");
        moveTo(at);
      }
      return;
    }
    handleNormalKey(key, snapshot, model, at);
  }

  function graphemeKey(key) {
    return key.length > 0 && segmenter.segment(key).containing(0).segment === key;
  }

  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", event => {
    if (event.isTrusted && extensionActive() && consumedKeys.delete(event.code || event.key)) {
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener("blur", event => {
    if (event.target === window) consumedKeys.clear();
  }, true);
  window.addEventListener("pointerdown", event => {
    if (state?.editor && pathIncludes(event.composedPath(), state.editor)) resetEditor();
  }, true);
})();
