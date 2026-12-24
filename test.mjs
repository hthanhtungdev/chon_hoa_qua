import assert from 'node:assert/strict';
import { normalizeBbox, parseGeminiResponse, extractKeyFromHash } from './app.js';

// 1. normalizeBbox: valid, clamped, inverted, invalid
assert.deepEqual(normalizeBbox([100, 200, 500, 600]), {
  top: 10,
  left: 20,
  height: 40,
  width: 40,
});
assert.deepEqual(normalizeBbox([-50, 0, 1200, 500]), {
  top: 0,
  left: 0,
  height: 100,
  width: 50,
});
assert.equal(normalizeBbox([100, 100, 100, 100]), null);
assert.equal(normalizeBbox([1, 2, 3]), null);

// 2. parseGeminiResponse: strips markdown fences, sorts by score, ensures best pick
const sample = '```json\n' + JSON.stringify({
  produce_type: 'Cà chua',
  summary: 'Nên chọn quả đỏ đều.',
  hand_check_tips: ['Cầm chắc tay'],
  items: [
    { label: 'Cà chua', score: 72, is_best: false, reason: 'Hơi xanh', box_2d: [100, 100, 300, 300] },
    { label: 'Cà chua', score: 95, is_best: false, reason: 'Đỏ đều, căng bóng', box_2d: [400, 400, 700, 700] },
    { label: 'Lỗi', score: 50, is_best: false, reason: 'Bad box', box_2d: [0, 0, 0, 0] },
  ],
}) + '\n```';

const parsed = parseGeminiResponse(sample);
assert.equal(parsed.items.length, 2);
assert.equal(parsed.items[0].score, 95);
assert.equal(parsed.items[0].index, 1);
assert.equal(parsed.items[0].is_best, true);
assert.equal(parsed.items[1].score, 72);
assert.equal(parsed.items[1].index, 2);

// 3. extractKeyFromHash
assert.equal(extractKeyFromHash('#key=AIzaTest123'), 'AIzaTest123');
assert.equal(extractKeyFromHash('#other=1'), null);
assert.equal(extractKeyFromHash(''), null);

console.log('All self-checks passed!');
