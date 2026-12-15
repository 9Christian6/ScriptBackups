(() => {
  "use strict";

  const limitedInputTypes = new Set(["email", "number"]);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const motions = new Set(["h", "j", "k", "l", "w", "b", "e", "W", "B", "E",
    "0", "^", "$", "gg", "G", "f", "F", "t", "T"]);
  const insertionKeys = new Set(["i", "a", "I", "A"]);
  const editingKeys = new Set(["Backspace", "Delete", "Enter"]);
  const motionKeys = new Map([
    ["ArrowLeft", "h"], ["ArrowDown", "j"], ["ArrowUp", "k"], ["ArrowRight", "l"],
    ["Home", "0"], ["End", "$"],
  ]);
  const consumedKeys = new Set();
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
    state = undefined;
  }

  function onEditorBlur(event) {
    if (event.currentTarget === state?.active) resetEditor();
  }

  function fieldSnapshot(editor) {
    const { selectionStart, selectionEnd, selectionDirection } = editor;
    return {
      text: editor.value,
      caret: selectionDirection === "backward" ? selectionStart : selectionEnd,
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
      delete() {
        const start = Math.min(selectionStart, selectionEnd);
        const end = Math.max(selectionStart, selectionEnd);
        if (start === end) return;
        context.updateText(start, end, "");
        context.updateSelection(start, start);
        selectionStart = selectionEnd = start;
        update(start, end);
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
    const kind = index => {
      const unit = graphemes.containing(index)?.segment;
      if (!unit || /^\s/u.test(unit)) return 0;
      return key === key.toUpperCase() || /^[\p{L}\p{M}\p{N}\p{Pc}]/u.test(unit) ? 1 : 2;
    };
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

  function motion(model, at, key, count, argument) {
    const { text, graphemes, lineStart, lineEnd, next, previous } = model;
    const start = lineStart(at);
    const end = lineEnd(at);
    const times = count || 1;
    if ("wbeWBE".includes(key)) return wordMotion(model, at, key, times);
    if (key === "0") return start;
    if (key === "^") return start + Math.max(0, text.slice(start, end).search(/\S/u));
    if (key === "$") {
      let endOfLine = end;
      for (let i = 1; i < times && endOfLine < text.length; i++) endOfLine = lineEnd(endOfLine + 1);
      return endOfLine;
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
        else if (key === "l" && next(at) < end) at = next(at);
        else break;
      }
      return at;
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
    const forward = key === "f" || key === "t";
    let found = at;
    for (let i = 0; i < times; i++) {
      do {
        const candidate = forward ? next(found) : previous(found);
        if (candidate === found || candidate < start || candidate >= end) return at;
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

  function normalSelection(snapshot, model, at) {
    if (state.mode !== "visual") {
      snapshot.select(at);
    } else if (at < state.anchor) {
      snapshot.select(model.next(state.anchor), at);
    } else {
      snapshot.select(state.anchor, model.next(at));
    }
  }

  function keydown(event) {
    if (!event.isTrusted) return;
    if (!event.repeat) consumedKeys.delete(event.code || event.key);
    if (event.isComposing || event.keyCode === 229) return;
    const focused = focusedEditor();
    if (!focused || !pathIncludes(event.composedPath(), focused.active)) return;
    const { editor, active, kind } = focused;
    if (state?.active !== active || state.editor !== editor) {
      state = { editor, active, mode: "insert", count: 0 };
      active.addEventListener("blur", onEditorBlur, { once: true });
    }
    let { key } = event;
    if (event.altKey || event.metaKey || event.getModifierState("AltGraph")) return;
    if (event.ctrlKey) {
      if (state.mode === "normal" && key === "r" && !event.shiftKey) {
        consume(event);
        history("Redo");
      }
      return;
    }

    if (key === "Escape" && state.mode === "normal") {
      consume(event);
      if (!event.repeat) {
        active.blur();
        if (kind === "document") document.getSelection()?.removeAllRanges();
        resetEditor();
      }
      return;
    }
    if (state.mode === "insert" && key !== "Escape") return;
    const textKey = graphemeKey(key);
    if (key !== "Escape" && !textKey && !motionKeys.has(key) && !editingKeys.has(key)) return;
    if (kind === "limited") {
      if (key === "Escape") {
        consume(event);
        if (!event.repeat) state.mode = "normal";
      } else if (textKey || editingKeys.has(key)) {
        consume(event);
        if (insertionKeys.has(key)) state.mode = "insert";
      }
      return;
    }
    consume(event);
    if (key === "Escape" && event.repeat) return;

    const snapshot = kind === "field" ? fieldSnapshot(editor)
      : kind === "context" ? contextSnapshot(editor.editContext) : richSnapshot(editor);
    const model = textModel(snapshot.text);
    const at = state.mode === "visual" ? state.cursor : model.normal(snapshot.caret);

    if (key === "Escape") {
      const target = state.mode === "insert" && snapshot.caret > model.lineStart(snapshot.caret)
        ? model.previous(snapshot.caret) : at;
      state = { editor, active, mode: "normal", count: 0 };
      snapshot.select(target);
      return;
    }

    const prefix = state.prefix;
    const find = prefix && prefix !== "g";
    if (!find && (/^[1-9]$/.test(key) || key === "0" && state.count)) {
      state.count = Math.min(9999, state.count * 10 + Number(key));
      return;
    }
    state.prefix = undefined;
    if (prefix === "g" && key === "g") key = "gg";
    else if (!prefix && ["g", "f", "F", "t", "T"].includes(key)) {
      state.prefix = key;
      return;
    }

    const count = state.count;
    state.count = 0;
    if (prefix === "g" && key !== "gg") return;
    const command = find ? prefix : motionKeys.get(key) ?? key;
    if (command !== "j" && command !== "k") state.column = undefined;
    if (motions.has(command)) {
      const target = model.normal(motion(model, at, command, count, key));
      state.cursor = target;
      normalSelection(snapshot, model, target);
    } else if (key === "v") {
      state.mode = state.mode === "visual" ? "normal" : "visual";
      state.anchor = state.cursor = at;
      normalSelection(snapshot, model, at);
    } else if (insertionKeys.has(key) && state.mode === "normal") {
      const positions = { i: at, a: Math.min(model.next(at), model.lineEnd(at)),
        I: motion(model, at, "^"), A: model.lineEnd(at) };
      state.mode = "insert";
      snapshot.select(positions[key]);
    } else if (key === "x" || state.mode === "visual" && ["d", "c"].includes(key)) {
      if (state.mode === "visual") {
        state.mode = key === "c" ? "insert" : "normal";
        if (at === state.anchor && model.next(at) === at) return;
      } else {
        let end = at;
        for (let i = 0; i < (count || 1) && end < model.lineEnd(at); i++) end = model.next(end);
        if (end === at) return;
        snapshot.select(at, end);
      }
      if (snapshot.delete) snapshot.delete();
      else document.execCommand("delete");
    } else if (key === "u" && state.mode === "normal") {
      history("Undo");
    }

    function history(command) {
      if (kind === "context") {
        active.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true, cancelable: true, composed: true, inputType: "history" + command,
        }));
      } else {
        document.execCommand(command.toLowerCase());
      }
    }
  }

  function graphemeKey(key) {
    return key.length > 0 && segmenter.segment(key).containing(0).segment === key;
  }

  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", event => {
    if (event.isTrusted && consumedKeys.delete(event.code || event.key)) {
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
