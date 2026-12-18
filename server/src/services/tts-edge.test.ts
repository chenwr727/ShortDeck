import assert from "node:assert/strict";
import test from "node:test";
import { parseEdgeWordMetadata } from "./tts-edge.js";

/** 流里首尾相接的多个 JSON 对象，模拟 Edge metadataStream 的原始字节 */
const RAW =
  '{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":1000000,"Duration":5375000,"text":{"Text":"FF","Length":2,"BoundaryType":"WordBoundary"}}}]}' +
  '{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":6500000,"Duration":1750000,"text":{"Text":"干","Length":1,"BoundaryType":"WordBoundary"}}}]}' +
  '{"Metadata":[{"Type":"SentenceBoundary","Data":{"Offset":1000000,"Duration":33370000,"text":{"Text":"FF干了十二年。","Length":9,"BoundaryType":"SentenceBoundary"}}}]}' +
  '{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":9125000,"Duration":3500000,"text":{"Text":"十二","Length":2,"BoundaryType":"WordBoundary"}}}]}' +
  '{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":12625000,"Duration":3375000,"text":{"Text":"年","Length":1,"BoundaryType":"WordBoundary"}}}]}';

test("解析 Edge 词边界：100ns 刻度换算成秒、过滤句边界、按时间排序", () => {
  const words = parseEdgeWordMetadata(RAW);
  assert.deepEqual(
    words.map((word) => word.text),
    ["FF", "干", "十二", "年"],
  );
  assert.equal(words[0]?.start, 0.1);
  assert.equal(words[0]?.end, 0.638);
  assert.equal(words[2]?.start, 0.913);
  assert.equal(words[2]?.end, 1.263);
});

test("残缺 JSON 或空文本被跳过，解析不崩", () => {
  const raw =
    'not json{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":0,"Duration":10000000,"text":{"Text":"  "}}}]}{"Metadata":[';
  assert.deepEqual(parseEdgeWordMetadata(raw), []);
  assert.deepEqual(parseEdgeWordMetadata(""), []);
});
