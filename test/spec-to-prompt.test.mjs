import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPrompt,
  buildSpec,
  buildWorkPrompt,
  buildWorkSpec,
} from '../lib/prompt.js';
import { promptFromSpec } from '../lib/spec-to-prompt.js';

const capturedAt = Date.UTC(2026, 11, 31, 7, 0, 0);

function makeCapture({ title, url, at = capturedAt }) {
  return {
    createdAt: at,
    meta: {
      page: {
        title,
        url,
        viewport: { width: 1280, height: 800 },
        dpr: 1,
        capturedAt: at,
      },
      image: { width: 2560, height: 1600 },
      element: {
        tag: 'button',
        id: 'pay',
        classes: ['primary'],
        text: 'Pay now',
        selector: 'button#pay',
        styles: { color: '#ffffff', 'background-color': '#4f46e5' },
      },
    },
  };
}

const rawAnnotations = [
  {
    id: 'region-1',
    type: 'region',
    x: 200,
    y: 300,
    w: 420,
    h: 120,
    intent: 'change',
    text: 'Make the pay button use the brand color and add a busy state.',
    clips: ['clip-1'],
  },
  {
    id: 'ellipse-1',
    type: 'ellipse',
    x: 170,
    y: 270,
    w: 480,
    h: 180,
    color: '#ff3b30',
    lineWidth: 4,
    note: 'Highlight the payment action.',
    clips: [],
  },
  {
    id: 'label-1',
    type: 'label',
    x: 720,
    y: 320,
    text: 'Primary action',
    color: '#4f46e5',
    fontSize: 22,
    note: 'Use this wording in the design review.',
    clips: [],
  },
];

const audioClips = {
  'clip-1': { duration: 7, mime: 'audio/wav', transcribed: true },
};

test('editforai/v1 round-trips to the canonical single-screenshot prompt', () => {
  const capture = makeCapture({ title: 'Checkout', url: 'https://example.test/checkout' });
  const overallNote = 'Keep the existing spacing system.';
  const spec = buildSpec({ capture, annotations: rawAnnotations, overallNote, audioClips });
  const expected = buildPrompt({ capture, annotations: rawAnnotations, overallNote, audioClips });
  const actual = promptFromSpec(JSON.parse(JSON.stringify(spec)));

  assert.equal(actual.schema, 'editforai/v1');
  assert.equal(actual.captureCount, 1);
  assert.equal(actual.itemCount, 3);
  assert.deepEqual(actual.warnings, []);
  assert.equal(actual.prompt, expected);
});

test('editforai/v2 round-trips to the canonical multi-screenshot prompt', () => {
  const first = makeCapture({ title: 'Checkout', url: 'https://example.test/checkout' });
  const second = makeCapture({
    title: 'Order complete',
    url: 'https://example.test/done',
    at: capturedAt + 60_000,
  });
  const secondAnnotations = [
    {
      id: 'region-2',
      type: 'region',
      x: 800,
      y: 100,
      w: 360,
      h: 90,
      intent: 'copy',
      text: 'Change the title to "Order confirmed".',
      clips: [],
    },
  ];
  const workItems = [
    { capture: first, annotations: rawAnnotations, audioClips },
    { capture: second, annotations: secondAnnotations, audioClips: {} },
  ];
  const overallNote = 'Use the same success illustration on both screens.';
  const allAudioClips = { ...audioClips };
  const spec = buildWorkSpec({ items: workItems, overallNote, audioClips: allAudioClips });
  const expected = buildWorkPrompt({ items: workItems, overallNote, audioClips: allAudioClips });
  const actual = promptFromSpec(JSON.parse(JSON.stringify(spec)));

  assert.equal(actual.schema, 'editforai/v2');
  assert.equal(actual.captureCount, 2);
  assert.equal(actual.itemCount, 4);
  assert.deepEqual(actual.warnings, []);
  assert.equal(actual.prompt, expected);
});

test('falls back to bounding boxes when raw shape geometry is missing', () => {
  const capture = makeCapture({ title: 'Checkout', url: 'https://example.test/checkout' });
  const spec = buildSpec({ capture, annotations: rawAnnotations, overallNote: '' });
  spec.annotations = [];
  const actual = promptFromSpec(spec);

  assert.equal(actual.itemCount, 3);
  assert.ok(actual.warnings.some((w) => w.includes('shape geometry was missing')));
  assert.match(actual.prompt, /Primary action/);
  assert.match(actual.prompt, /Highlight the payment action/);
});

test('rejects unsupported or incomplete specs', () => {
  assert.throws(() => promptFromSpec(null), /must be a JSON object/);
  assert.throws(() => promptFromSpec({ schema: 'other/v9' }), /Unsupported EditForAI spec schema/);
  assert.throws(() => promptFromSpec({ schema: 'editforai/v2', captures: [] }), /no captures/);
});
