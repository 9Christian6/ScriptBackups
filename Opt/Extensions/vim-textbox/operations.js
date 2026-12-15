// Ranges are half-open UTF-16 offsets, as used by the browser's selection APIs.
const vimOperations = (() => {
  function lines(model, first, last = first, count = 1) {
    const start = model.lineStart(Math.min(first, last));
    let end = model.lineEnd(Math.max(first, last));
    while (--count > 0 && end < model.text.length) end = model.lineEnd(end + 1);
    return { start, end, linewise: true };
  }

  function wordKind(model, offset, big) {
    const unit = model.graphemes.containing(offset)?.segment;
    if (!unit || /^\s/u.test(unit)) return 0;
    return big || /^[\p{L}\p{M}\p{N}\p{Pc}]/u.test(unit) ? 1 : 2;
  }

  function word(model, at, key, count, around) {
    const { text, next, previous } = model;
    const kind = offset => wordKind(model, offset, key === "W");
    const initial = kind(at);
    let start = at;
    while (start > 0 && (initial || text[previous(start)] !== "\n") &&
        kind(previous(start)) === initial) start = previous(start);
    let end = at;
    while (end < text.length && kind(end) === initial &&
        (initial || text[end] !== "\n")) end = next(end);
    for (let i = 1; i < count && end < text.length; i++) {
      while (end < text.length && !kind(end)) end = next(end);
      const current = kind(end);
      while (end < text.length && kind(end) === current) end = next(end);
    }
    if (around) {
      if (!initial) {
        const after = kind(end);
        while (end < text.length && after && kind(end) === after) end = next(end);
      } else {
        const wordEnd = end;
        while (end < text.length && !kind(end) && text[end] !== "\n") end = next(end);
        if (end === wordEnd) {
          while (start > 0 && !kind(previous(start)) &&
              text[previous(start)] !== "\n") start = previous(start);
        }
      }
    }
    return { start, end };
  }

  const brackets = {
    "(": "()", ")": "()", b: "()",
    "[": "[]", "]": "[]",
    "{": "{}", "}": "{}", B: "{}",
    "<": "<>", ">": "<>",
  };

  function paired(text, at, open, close, count, around) {
    const stack = [];
    const containing = [];
    for (let offset = 0; offset < text.length; offset++) {
      if (text[offset] === open) stack.push(offset);
      else if (text[offset] === close && stack.length) {
        const start = stack.pop();
        if (start <= at && at <= offset) containing.push([start, offset]);
      }
    }
    const pair = containing[count - 1];
    if (pair) return { start: pair[0] + (around ? 0 : 1), end: pair[1] + (around ? 1 : 0) };
  }

  function matchBracket(text, at, end) {
    let start = at;
    while (start < end && !"()[]{}".includes(text[start])) start++;
    const pair = brackets[text[start]];
    if (!pair || start >= end) return null;
    const forward = text[start] === pair[0];
    let depth = 1;
    for (let offset = start + (forward ? 1 : -1); offset >= 0 && offset < text.length;
      offset += forward ? 1 : -1) {
      if (text[offset] === text[start]) depth++;
      else if (pair.includes(text[offset]) && --depth === 0) return offset;
    }
    return null;
  }

  function quoted(model, at, key, count, around) {
    const { text, lineStart, lineEnd } = model;
    const pairs = [];
    let opening;
    for (let offset = lineStart(at); offset < lineEnd(at); offset++) {
      if (text[offset] === "\\") offset++;
      else if (text[offset] === key) {
        if (opening === undefined) opening = offset;
        else {
          pairs.push([opening, offset]);
          opening = undefined;
        }
      }
    }
    const index = pairs.findIndex(([, end]) => end >= at);
    if (index < 0 || !pairs[index + count - 1]) return;
    let [start] = pairs[index];
    let [, end] = pairs[index + count - 1];
    if (!around) return { start: start + 1, end };
    end++;
    const after = end;
    while (/[ \t]/.test(text[end] ?? "")) end++;
    if (after === end) while (/[ \t]/.test(text[start - 1] ?? "")) start--;
    return { start, end };
  }

  function tagged(text, at, count, around) {
    const stack = [];
    const pairs = [];
    for (const match of text.matchAll(/<(\/?)([\w][\w:-]*)(?:"[^"]*"|'[^']*'|[^'"<>])*?>/g)) {
      const [tag, closing, name] = match;
      if (closing) {
        const index = stack.findLastIndex(item => item.name === name);
        if (index < 0) continue;
        const opening = stack[index];
        stack.length = index;
        const end = match.index + tag.length;
        if (opening.start <= at && at < end) pairs.push(around
          ? { start: opening.start, end } : { start: opening.end, end: match.index });
      } else if (!tag.endsWith("/>")) {
        stack.push({ name, start: match.index, end: match.index + tag.length });
      }
    }
    return pairs[count - 1];
  }

  function textObject(model, at, key, count, around) {
    if (key === "w" || key === "W") return word(model, at, key, count, around);
    if (brackets[key]) return paired(model.text, at, ...brackets[key], count, around);
    if (["\"", "'", "`"].includes(key)) return quoted(model, at, key, count, around);
    if (key === "t") return tagged(model.text, at, count, around);
    if (key === "p" || key === "s") {
      const boundary = key === "p" ? /\n[ \t]*\n[\s\n]*/g : /[.!?]+["')\]]*\s+/g;
      const spans = [...model.text.matchAll(boundary)];
      const before = spans.findLast(item => item.index + item[0].length <= at);
      const following = spans.filter(item => item.index + item[0].length > at)[count - 1];
      const start = before ? before.index + before[0].length : 0;
      const end = following ? following.index + (around ? following[0].length
        : key === "s" ? following[0].trimEnd().length : 0) : model.text.length;
      if (key === "p") return lines(model, start, around ? model.previous(end) : end);
      return { start, end };
    }
  }

  function operatorMotion(model, at, target, key) {
    if (["j", "k", "gg", "G", "+", "-", "_"].includes(key)) return lines(model, at, target);
    const start = Math.min(at, target);
    let end = Math.max(at, target);
    if (["e", "E", "ge", "gE", "g_", "f", "t", "%", ";", ","].includes(key)) end = model.next(end);
    const targetLine = model.lineStart(target);
    if (["w", "W"].includes(key) && model.lineStart(at) !== targetLine &&
        !model.text.slice(targetLine, target).trim()) {
      end = targetLine - 1;
    }
    return { start, end };
  }

  function shift(text, right) {
    return text.split("\n").map(line => right ? line && "  " + line
      : line.replace(/^(?:\t| {1,2})/, "")).join("\n");
  }

  function transform(text, operator) {
    if (operator === "gu") return text.toLowerCase();
    if (operator === "gU") return text.toUpperCase();
    if (operator === "g~") return Array.from(text, char =>
      char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()).join("");
    if (operator === "g?") return text.replace(/[a-z]/gi, character => {
      const base = character <= "Z" ? 65 : 97;
      return String.fromCharCode(base + (character.charCodeAt(0) - base + 13) % 26);
    });
    if (operator === ">" || operator === "<") return shift(text, operator === ">");
    if (operator === "=") {
      const indentation = text.match(/^[ \t]*/)[0];
      return text.split("\n").map(line => line && indentation + line.trimStart()).join("\n");
    }
    if (operator === "gq" || operator === "gw") {
      return text.split(/\n\s*\n/).map(paragraph => {
        const lines = [];
        let line = "";
        for (const part of paragraph.trim().split(/\s+/)) {
          if (line && line.length + part.length >= 80) {
            lines.push(line);
            line = "";
          }
          line += (line ? " " : "") + part;
        }
        return [...lines, line].join("\n");
      }).join("\n\n");
    }
    return text;
  }

  return { lines, word, wordKind, textObject, matchBracket, operatorMotion, transform };
})();
