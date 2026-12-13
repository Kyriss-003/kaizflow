import assert from "node:assert/strict";
import { findWordOverlap, mergeTranscripts } from "../src/native.ts";

function words(text) {
  return text.trim().split(/\s+/);
}

// Exact overlap is dropped.
assert.equal(
  mergeTranscripts("hello brave new world", "new world today"),
  "hello brave new world today",
);
// Punctuation/case differences still count as overlap.
assert.equal(
  mergeTranscripts("Hello, World!", "world today"),
  "Hello, World! today",
);
// No overlap: tail appended verbatim (finishDictation falls back to a
// full transcription in this case; merge itself stays predictable).
assert.equal(mergeTranscripts("hello there", "general kenobi"), "hello there general kenobi");
// Empty sides.
assert.equal(mergeTranscripts("", "tail only"), "tail only");
assert.equal(mergeTranscripts("base only", ""), "base only");
// Overlap detection helper.
assert.equal(findWordOverlap(words("a b c d"), words("c d e")), 2);
assert.equal(findWordOverlap(words("a b c"), words("x y z")), 0);

console.log("merge tests passed");
