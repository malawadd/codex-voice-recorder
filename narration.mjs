import { recordSegment } from './engine/codex-voice.mjs';

export const MAX_TEXT_CHARACTERS = 24000;
const SEGMENT_CHARACTERS = 260;
const RETRY_SEGMENT_CHARACTERS = 130;
const MAX_PCM_BYTES = 96 * 1024 * 1024;

export function cleanText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Enter some text to read.');
  if (text.length > MAX_TEXT_CHARACTERS) throw new Error(`Use at most ${MAX_TEXT_CHARACTERS.toLocaleString('en-US')} characters.`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) {
    throw new Error('Use plain text. The script contains a control character.');
  }
  return text.trim();
}

export function segmentText(text, size = SEGMENT_CHARACTERS) {
  if (!Number.isSafeInteger(size) || size < 16) throw new Error('The narration segment size is invalid.');
  const paragraphs = cleanText(text).split(/\r?\n[\t ]*\r?\n+/u);
  const sentencer = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const segments = [];
  let current = '';
  function add(part) {
    if (current && current.length + part.length + 1 > size) {
      segments.push(current);
      current = '';
    }
    current += `${current ? ' ' : ''}${part}`;
  }
  for (const paragraph of paragraphs) {
    for (const { segment } of sentencer.segment(paragraph)) {
      let piece = segment.trim();
      while (piece.length > size) {
        // Split a long sentence at whitespace when possible. Keep UTF-16 pairs intact.
        const boundary = piece.slice(0, size + 1).search(/\s+\S*$/u);
        let end = boundary > size / 2 ? boundary : size;
        if (/^[\uDC00-\uDFFF]/u.test(piece[end])) end--;
        add(piece.slice(0, end).trim());
        piece = piece.slice(end).trimStart();
      }
      if (piece) add(piece);
    }
  }
  if (current) segments.push(current);
  return segments;
}

export function normalizeVoice(voice) {
  if (voice == null || voice === '' || voice === 'default') return null;
  if (typeof voice !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/u.test(voice)) throw new Error('Choose a voice name from the Codex list.');
  return voice;
}

// Keep numeric punctuation before stripping sentence punctuation. Losing a sign or a
// unit can change the meaning even when the surrounding words still match.
const wordCharacter = String.raw`[\p{L}\p{N}\p{M}]`;
const numeral = String.raw`(?:\p{Nd}+(?:[.,\u066b\u066c]\p{Nd}+)*|[.,\u066b]\p{Nd}+)`;
const optionalSign = String.raw`(?:[+−-]\s*)?`;
const tokens = new RegExp([
  String.raw`\(\s*(?:\p{Sc}\s*${numeral}|${numeral}\s*\p{Sc})\s*\)`,
  String.raw`(?<!${wordCharacter})${optionalSign}(?:\p{Sc}\s*)?${optionalSign}${numeral}(?:\s*[%\u066a‰‱\p{Sc}])?(?!${wordCharacter})`,
  String.raw`${wordCharacter}+`,
  String.raw`[\p{Sc}%\u066a‰‱+−]|(?<=\p{Nd})[.,'’\u066b\u066c](?=\p{Nd})`,
  String.raw`[-‒–](?=\p{Nd})|(?<=\p{Nd})[-‒–]|(?<=\p{Nd})—(?=\p{Nd})`,
].join('|'), 'gu');

function words(text) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/\bhelp\s+desk\b/gu, 'helpdesk')
    .replace(/(?<!\p{Nd})['’]|['’](?!\p{Nd})/gu, '')
    .match(tokens)?.map(token => token.replace(/\s/gu, '').replaceAll('−', '-')) ?? [];
}

const smallNumbers = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = [null, null, 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const scales = [[1_000_000, 'million'], [1_000, 'thousand'], [100, 'hundred']];
const currencyUnits = new Map([
  ['$', ['dollar', 'dollars', 'cent', 'cents']],
  ['€', ['euro', 'euros', 'cent', 'cents']],
  ['£', ['pound', 'pounds', 'penny', 'pence']],
]);

function cardinal(number) {
  if (number < 20) return smallNumbers[number];
  if (number < 100) return number % 10 ? `${tens[Math.floor(number / 10)]} ${smallNumbers[number % 10]}` : tens[number / 10];
  const [divisor, scale] = scales.find(([value]) => number >= value);
  const prefix = `${cardinal(Math.floor(number / divisor))} ${scale}`;
  return number % divisor ? `${prefix} ${cardinal(number % divisor)}` : prefix;
}

function cardinalReadings(number) {
  const readings = [cardinal(number)];
  const remainder = number % 100;
  if (number >= 100 && remainder) readings.push(`${cardinal(number - remainder)} and ${cardinal(remainder)}`);
  return readings;
}

function digitReadings(digits) {
  return [...digits].map(digit => smallNumbers[Number(digit)]).join(' ');
}

function numberReadings(token) {
  // These alternatives cover common English readings. Leave locale-dependent separators
  // and other unsupported notation intact so a comparison cannot silently change a value.
  const match = /^([+-]?)([$€£]?)([+-]?)(\d{0,9})(?:\.(\d{1,12}))?([$€£%]?)$/u.exec(token);
  if (!match) return [];
  const [, firstSign, prefix, secondSign, whole, fraction, suffix] = match;
  if ((!whole && !fraction) || (firstSign && secondSign) || (prefix && suffix)) return [];

  const sign = firstSign || secondSign;
  const amount = Number(whole);
  const readings = /^0\d/u.test(whole) ? [digitReadings(whole)] : cardinalReadings(amount);
  const numberText = fraction ? `${whole}.${fraction}` : whole;
  const units = currencyUnits.get(prefix || suffix);
  let phrases;

  if (units) {
    if (fraction?.length > 2) return [];
    const cents = Number((fraction ?? '').padEnd(2, '0'));
    const major = amount === 1 ? units[0] : units[1];
    phrases = [...readings, whole || '0'].flatMap(reading => {
      const base = `${reading} ${major}`;
      if (!cents) return [base];
      const minor = `${cardinal(cents)} ${cents === 1 ? units[2] : units[3]}`;
      return [`${base} and ${minor}`, `${base} ${minor}`];
    });
  } else {
    if (fraction) {
      const decimal = `point ${digitReadings(fraction)}`;
      for (const [index, reading] of readings.entries()) readings[index] = `${reading} ${decimal}`;
      if (whole === '' || whole === '0') readings.push(decimal);
    } else if (!sign && !suffix && whole.length === 4 && amount >= 1100 && amount <= 2099 && amount !== 2000) {
      const century = cardinal(Math.floor(amount / 100));
      const year = amount % 100;
      readings.push(`${century} ${year === 0 ? 'hundred' : year < 10 ? `oh ${cardinal(year)}` : cardinal(year)}`);
    }
    phrases = suffix === '%' ? [...readings, numberText].map(reading => `${reading} percent`) : readings;
    if (sign && !suffix) phrases.push(numberText);
  }
  const signWord = sign === '-' ? 'minus ' : sign === '+' ? 'plus ' : '';
  return phrases.map(phrase => `${signWord}${phrase}`.split(' '));
}

function equivalentLength(token, other, start) {
  return numberReadings(token).find(reading => reading.every((word, index) => word === other[start + index]))?.length ?? 0;
}

export function transcriptMatches(script, spoken) {
  if (typeof spoken !== 'string') return false;
  const expected = words(script);
  const actual = words(spoken);
  if (!expected.length) return false;

  let left = 0;
  let right = 0;
  while (left < expected.length && right < actual.length) {
    if (expected[left] === actual[right]) {
      left++;
      right++;
      continue;
    }
    const spokenLength = equivalentLength(expected[left], actual, right);
    if (spokenLength) {
      left++;
      right += spokenLength;
      continue;
    }
    const writtenLength = equivalentLength(actual[right], expected, left);
    if (!writtenLength) return false;
    left += writtenLength;
    right++;
  }
  return left === expected.length && right === actual.length;
}

function wavHeader(size, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(size + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  return header;
}

export async function recordNarration(text, { voice, signal, onProgress = () => {}, read = recordSegment } = {}) {
  const segments = segmentText(text);
  const requestedVoice = normalizeVoice(voice);
  const audio = [];
  const transcripts = [];
  let bytes = 0;
  let rate;
  const report = (phase, completedSegments) => onProgress({ phase, completedSegments, totalSegments: segments.length });

  for (let index = 0; index < segments.length;) {
    const segment = segments[index];
    signal?.throwIfAborted();
    report('capturing', index);
    let take = await read(segment, { voice: requestedVoice, signal });
    report('checking', index);
    if (!transcriptMatches(segment, take.transcript)) {
      report('retrying', index);
      take = await read(segment, { voice: requestedVoice, signal });
      if (!transcriptMatches(segment, take.transcript)) {
        if (segment.length > RETRY_SEGMENT_CHARACTERS) {
          segments.splice(index, 1, ...segmentText(segment, RETRY_SEGMENT_CHARACTERS));
          report('retrying', index);
          continue;
        }
        throw new Error(`Codex changed some words in segment ${index + 1} of ${segments.length}. Try a shorter script or another listed voice.`);
      }
    }
    if (!Buffer.isBuffer(take.pcm) || take.pcm.length < 2 || take.pcm.length % 2 !== 0 ||
        !Number.isSafeInteger(take.sampleRate) || take.sampleRate < 8000 || take.sampleRate > 48000 ||
        (rate !== undefined && rate !== take.sampleRate)) {
      throw new Error('Codex returned an unexpected audio format.');
    }
    if (requestedVoice !== null && take.voice !== requestedVoice) throw new Error('Codex did not keep the requested voice.');
    rate = take.sampleRate;
    if (audio.length) {
      const pause = Buffer.alloc(Math.round(rate * 0.14) * 2);
      audio.push(pause);
      bytes += pause.length;
    }
    bytes += take.pcm.length;
    if (bytes > MAX_PCM_BYTES) throw new Error('This recording is too large. Record the script in two parts.');
    audio.push(take.pcm);
    transcripts.push(take.transcript.trim());
    index++;
  }
  signal?.throwIfAborted();
  report('joining', segments.length);
  return {
    wav: Buffer.concat([wavHeader(bytes, rate), ...audio], 44 + bytes),
    durationSeconds: bytes / (rate * 2),
    sampleRate: rate,
    segments: segments.length,
    voice: requestedVoice,
    transcript: transcripts.join('\n\n'),
  };
}
