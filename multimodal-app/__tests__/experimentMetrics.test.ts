import { csvCell, firstAnswerAudioTiming, percentile, phaseDurationMs, summarizeRuns } from '../lib/experimentMetrics';

describe('trial timing and quality summary', () => {
  test('uses event order to calculate timings and leaves missing phases blank', () => {
    const run = { task: 'item', events: [
      { phase: 'trial_start', elapsedMs: 0 },
      { phase: 'inference_start', elapsedMs: 420 },
      { phase: 'first_token', elapsedMs: 890 },
      { phase: 'inference_end', elapsedMs: 1300 },
    ] };
    expect(phaseDurationMs(run, 'inference_start', 'inference_end')).toBe(880);
    expect(phaseDurationMs(run, 'inference_end', 'inference_start')).toBeNull();
    expect(phaseDurationMs(run, 'trial_start', 'first_audio')).toBeNull();
  });

  test('calculates interpolated percentiles without changing input order', () => {
    const values = [900, 100, 300, 500];
    expect(percentile(values, 50)).toBe(400);
    expect(percentile(values, 90)).toBeCloseTo(780);
    expect(values).toEqual([900, 100, 300, 500]);
    expect(percentile([], 50)).toBeNull();
  });

  test('separates misses from false positives and excludes unfinished trials', () => {
    const events = [
      { phase: 'trial_start', elapsedMs: 0 },
      { phase: 'request_start', elapsedMs: 500 },
      { phase: 'answer_ready', elapsedMs: 1400 },
      { phase: 'first_audio', elapsedMs: 2000 },
    ];
    const summary = summarizeRuns([
      { task: 'item', events, outcome: { targetPresent: true, found: true, taskCompleted: true } },
      { task: 'item', events, outcome: { targetPresent: true, found: false, taskCompleted: false } },
      { task: 'item', events, outcome: { targetPresent: false, found: true, taskCompleted: false } },
      { task: 'item', events, outcome: { targetPresent: false, found: false, taskCompleted: true } },
      { task: 'item', events },
    ]);
    expect(summary.trials).toBe(4);
    expect(summary.taskSuccessRate).toBe(0.5);
    expect(summary.itemMissRate).toBe(0.5);
    expect(summary.itemFalsePositiveRate).toBe(0.5);
    expect(summary.usefulAnswerP50Ms).toBe(1500);
  });

  test('ignores setup speech and pairs a camera answer with the actual capture', () => {
    const run = { task: 'item', events: [
      { phase: 'trial_start', elapsedMs: 0 },
      { phase: 'first_audio', elapsedMs: 100 },
      { phase: 'speech_end', elapsedMs: 600 },
      { phase: 'camera_capture_start', elapsedMs: 1200 },
      { phase: 'answer_ready', elapsedMs: 2500 },
      { phase: 'first_audio', elapsedMs: 2600 },
      { phase: 'speech_end', elapsedMs: 4300 },
    ] };
    expect(firstAnswerAudioTiming(run)).toEqual({
      actionToAudioMs: 1400, trialToAudioMs: 2600, speechDurationMs: 1700,
    });
  });

  test('does not treat interrupted speech as a completed spoken answer', () => {
    const run = { task: 'conversation', events: [
      { phase: 'trial_start', elapsedMs: 0 },
      { phase: 'request_start', elapsedMs: 900 },
      { phase: 'answer_ready', elapsedMs: 2000 },
      { phase: 'first_audio', elapsedMs: 2100 },
      { phase: 'speech_interrupted', elapsedMs: 2300 },
    ] };
    expect(firstAnswerAudioTiming(run)).toEqual({
      actionToAudioMs: 1200, trialToAudioMs: 2100, speechDurationMs: null,
    });
    expect(firstAnswerAudioTiming({ task: 'conversation', events: [
      { phase: 'trial_start', elapsedMs: 0 }, { phase: 'first_audio', elapsedMs: 50 },
    ] }).actionToAudioMs).toBeNull();
  });

  test('does not attribute late audio to an answer superseded by a new capture', () => {
    const run = { task: 'item', events: [
      { phase: 'trial_start', elapsedMs: 0 },
      { phase: 'camera_capture_start', elapsedMs: 100 },
      { phase: 'answer_ready', elapsedMs: 600 },
      { phase: 'camera_capture_start', elapsedMs: 700 },
      { phase: 'first_audio', elapsedMs: 800 },
      { phase: 'answer_ready', elapsedMs: 1200 },
      { phase: 'first_audio', elapsedMs: 1400 },
    ] };
    expect(firstAnswerAudioTiming(run)).toEqual({
      actionToAudioMs: 700, trialToAudioMs: 1400, speechDurationMs: null,
    });
  });

  test('CSV quotes notes and blocks spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("example")')).toBe('"\'=HYPERLINK(""example"")"');
    expect(csvCell('first line,\nsecond line')).toBe('"first line,\nsecond line"');
    expect(csvCell(false)).toBe('"false"');
  });
});
