const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../operations.js"), "utf8");
const operations = vm.runInNewContext(source + "\nvimOperations");
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function model(text) {
  const graphemes = segmenter.segment(text);
  return {
    text,
    graphemes,
    previous: at => graphemes.containing(at - 1)?.index ?? 0,
    next: at => {
      const current = graphemes.containing(at);
      return current ? current.index + current.segment.length : text.length;
    },
    lineStart: at => at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1,
    lineEnd: at => {
      const newline = text.indexOf("\n", at);
      return newline === -1 ? text.length : newline;
    },
  };
}

function selected(buffer, range) {
  return buffer.text.slice(range.start, range.end);
}

test("wordwise operators preserve the line break after the last word they span", () => {
  const buffer = model("one\n  two\nthree four");
  assert.equal(selected(buffer, operations.operatorMotion(buffer, 0, 6, "w")), "one");
  assert.equal(selected(buffer, operations.operatorMotion(buffer, 0, 10, "w")), "one\n  two");
  assert.equal(selected(buffer, operations.operatorMotion(buffer, 0, 16, "w")), "one\n  two\nthree ");
});

test("inclusive motions use whole grapheme clusters", () => {
  const buffer = model("a👩‍💻b");
  assert.equal(selected(buffer, operations.operatorMotion(buffer, 0, 1, "f")), "a👩‍💻");
});

test("counts expand bracket objects outward and exclude delimiters for inner objects", () => {
  const buffer = model("(a (β) c)");
  assert.equal(selected(buffer, operations.textObject(buffer, 4, ")", 1, false)), "β");
  assert.equal(selected(buffer, operations.textObject(buffer, 4, ")", 2, true)), "(a (β) c)");
  assert.equal(operations.matchBracket(buffer.text, 0, buffer.text.length), 8);
});

test("quote objects skip escaped quote characters and tag objects handle nesting", () => {
  const quoted = model('one "a\\"b" next');
  assert.equal(selected(quoted, operations.textObject(quoted, 7, '"', 1, true)), '"a\\"b" ');
  const tagged = model("<a><b>text</b></a>");
  assert.equal(selected(tagged, operations.textObject(tagged, 8, "t", 2, false)), "<b>text</b>");
});

test("linewise range counts include a final empty line", () => {
  const buffer = model("a\nb\n");
  const range = operations.lines(buffer, 0, 0, 3);
  assert.equal(selected(buffer, range), "a\nb\n");
  assert.equal(range.linewise, true);
});
