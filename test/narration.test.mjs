import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordNarration, segmentText, transcriptMatches } from '../narration.mjs';

test('accepts common English spoken numbers without changing surrounding words', () => {
  const cases = [
    ['In 2026 it fell 24%.', 'In twenty twenty-six it fell twenty-four percent.'],
    ['The examples use 1905 and 2003.', 'The examples use nineteen oh five and two thousand and three.'],
    ['It changed by −2.5%.', 'It changed by minus 2.5 percent.'],
    ['Enter +12 or 007.', 'Enter plus twelve or zero zero seven.'],
    ['Pay $1.25 or 2€.', 'Pay one dollar and twenty-five cents or two euros.'],
    ['Pay 50 dollars or one pound and two pence.', 'Pay $50 or £1.02.'],
    ['There were twenty-four cards in 2026.', 'There were 24 cards in twenty twenty-six.'],
    ['L’équipe a écrit ١٢٫٥٪ et １２.', 'L’équipe a écrit ١٢٫٥٪ et 12.'],
    ['Call the Help Desk—2 people are waiting.', 'Call the helpdesk. Two people are waiting.'],
  ];
  for (const [script, spoken] of cases) {
    assert.equal(transcriptMatches(script, spoken), true, `${script} / ${spoken}`);
  }
});

test('rejects changed numeric signs, separators, and units', () => {
  const cases = [
    ['Pay −2.', 'Pay 2.'],
    ['Use +2.', 'Use two.'],
    ['Add –2.', 'Add 2.'],
    ['The value is 2.5.', 'The value is 2 5.'],
    ['The value is .5.', 'The value is 5.'],
    ['The value is 1.234.', 'The value is 1,234.'],
    ['The value is 1’234.', 'The value is 1234.'],
    ['The value is ١٢٫٥.', 'The value is ١٢ ٥.'],
    ['The value is 2.05.', 'The value is two point five.'],
    ['Use 2–5.', 'Use 2 5.'],
    ['The version is V2.5.', 'The version is V2 5.'],
    ['Charge $50.', 'Charge 50.'],
    ['Charge $50.', 'Charge fifty euros.'],
    ['Charge ($50).', 'Charge $50.'],
    ['Charge $1.05.', 'Charge one dollar and fifty cents.'],
    ['It fell 24%.', 'It fell twenty-four.'],
    ['It fell 24%.', 'It fell forty-two percent.'],
    ['Call 007.', 'Call seven.'],
    ['Call the Help Desk. It’s open at 2.', 'Call the helpdesk. It is open at 2.'],
    ['!!!', '...'],
  ];
  for (const [script, spoken] of cases) {
    assert.equal(transcriptMatches(script, spoken), false, `${script} / ${spoken}`);
  }
});

test('retries changed words and joins all verified segments into one ordered WAV', async () => {
  const first = `2026 was the ${'first '.repeat(30)}year.`;
  const second = `24% was the ${'next '.repeat(31)}change.`;
  const script = `${first}\n\n${second}`;
  assert.deepEqual(segmentText(script), [first, second]);

  const actions = [];
  const progress = [];
  const firstPcm = Buffer.from([16, 1, 32, 1]);
  const secondPcm = Buffer.from([48, 1, 64, 1]);
  const sampleRate = 24_000;
  const voice = 'juniper';
  const result = await recordNarration(script, {
    voice,
    onProgress: entry => progress.push(entry),
    read: async (segment, requested) => {
      assert.equal(requested.voice, voice);
      actions.push(segment);
      if (segment === first) {
        const year = actions.length === 1 ? 'twenty twenty-five' : 'twenty twenty-six';
        return { transcript: segment.replace('2026', year), pcm: firstPcm, sampleRate, voice };
      }
      return { transcript: segment.replace('24%', 'twenty-four percent'), pcm: secondPcm, sampleRate, voice };
    },
  });

  assert.deepEqual(actions, [first, first, second]);
  assert.equal(result.segments, 2);
  assert.equal(result.voice, voice);
  assert.equal(result.transcript, `${first.replace('2026', 'twenty twenty-six')}\n\n${second.replace('24%', 'twenty-four percent')}`);
  assert.deepEqual(progress.at(-1), { phase: 'joining', completedSegments: 2, totalSegments: 2 });

  const audio = Buffer.concat([firstPcm, Buffer.alloc(Math.round(sampleRate * 0.14) * 2), secondPcm]);
  assert.equal(result.wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(result.wav.readUInt32LE(4), audio.length + 36);
  assert.equal(result.wav.readUInt16LE(22), 1);
  assert.equal(result.wav.readUInt32LE(24), sampleRate);
  assert.equal(result.wav.readUInt16LE(34), 16);
  assert.equal(result.wav.readUInt32LE(40), audio.length);
  assert.deepEqual(result.wav.subarray(44), audio);
});

test('splits a repeatedly shortened take and checks the smaller parts in script order', async () => {
  const text = 'At first light, the harbor was quiet. A small wooden boat waited beside the stone steps. Mira carried a blue notebook and a cup of tea. She sat on the bench and listened to the water.';
  const attempted = [];
  const take = await recordNarration(text, { read: async (part) => {
    attempted.push(part);
    return { transcript: part === text ? 'Mm-hmm.' : part, pcm: Buffer.alloc(4), sampleRate: 24000 };
  } });
  assert.deepEqual(attempted.slice(0, 2), [text, text]);
  assert.equal(take.segments, 2);
  assert.equal(take.transcript.replaceAll('\n\n', ' '), text);
});
