export type TrialOutcome = {
  targetPresent?: boolean;
  found?: boolean;
  taskCompleted?: boolean;
  quality?: 0 | 1 | 2;
  groundedness?: 0 | 1 | 2;
  clarity?: 0 | 1 | 2;
  usefulNextStep?: 0 | 1 | 2;
  uncertainty?: 0 | 1 | 2;
  transcriptCorrect?: boolean;
  answerCorrect?: boolean;
  notes?: string;
};

export type TrialTiming = { phase: string; elapsedMs: number };

export type SummarizableRun = {
  task: string;
  events: TrialTiming[];
  outcome?: TrialOutcome;
};

export function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Guard exported trial notes against spreadsheet formula execution.
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function phaseDurationMs(run: SummarizableRun, from: string, to: string): number | null {
  const start = run.events.find((event) => event.phase === from)?.elapsedMs;
  const end = run.events.find((event) => event.phase === to)?.elapsedMs;
  return start !== undefined && end !== undefined && end >= start ? end - start : null;
}

/** First spoken answer after the user's request or camera capture, excluding setup prompts. */
export function firstAnswerAudioTiming(run: SummarizableRun): {
  actionToAudioMs: number | null;
  trialToAudioMs: number | null;
  speechDurationMs: number | null;
} {
  const events = run.events;
  const trialStart = events.find((event) => event.phase === 'trial_start')?.elapsedMs;
  const actionPhases = run.task === 'conversation'
    ? ['request_start'] : ['camera_capture_start', 'request_start'];

  for (let readyIndex = 0; readyIndex < events.length; readyIndex++) {
    const ready = events[readyIndex];
    if (ready.phase !== 'answer_ready') continue;
    let action: TrialTiming | undefined;
    for (let index = readyIndex - 1; index >= 0; index--) {
      const candidate = events[index];
      if (actionPhases.includes(candidate.phase) && candidate.elapsedMs <= ready.elapsedMs) {
        action = candidate;
        break;
      }
    }
    if (!action) continue;
    for (let audioIndex = readyIndex + 1; audioIndex < events.length; audioIndex++) {
      const audio = events[audioIndex];
      // A fresh request/capture supersedes this answer before it became audible.
      if (audio.phase === 'answer_ready' || actionPhases.includes(audio.phase)) break;
      if (audio.phase !== 'first_audio' || audio.elapsedMs < ready.elapsedMs) continue;
      let speechDurationMs: number | null = null;
      for (let endIndex = audioIndex + 1; endIndex < events.length; endIndex++) {
        const end = events[endIndex];
        if (end.phase === 'first_audio' || end.phase === 'speech_interrupted' || end.phase === 'speech_error') break;
        if (end.phase === 'speech_end' && end.elapsedMs >= audio.elapsedMs) {
          speechDurationMs = end.elapsedMs - audio.elapsedMs;
          break;
        }
      }
      return {
        actionToAudioMs: audio.elapsedMs - action.elapsedMs,
        trialToAudioMs: trialStart !== undefined && audio.elapsedMs >= trialStart
          ? audio.elapsedMs - trialStart : null,
        speechDurationMs,
      };
    }
  }
  return { actionToAudioMs: null, trialToAudioMs: null, speechDurationMs: null };
}

export function percentile(values: number[], percent: number): number | null {
  if (!values.length || percent < 0 || percent > 100) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * percent / 100;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function summarizeRuns(runs: SummarizableRun[]) {
  const completed = runs.filter((run) => run.outcome);
  const usefulAnswerMs = completed.map((run) => firstAnswerAudioTiming(run).actionToAudioMs)
    .filter((value): value is number => value !== null);
  const modelMs = completed.map((run) => phaseDurationMs(run, 'inference_start', 'inference_end'))
    .filter((value): value is number => value !== null);
  const itemRuns = completed.filter((run) => run.task === 'item' && run.outcome?.targetPresent !== undefined && run.outcome?.found !== undefined);
  const present = itemRuns.filter((run) => run.outcome?.targetPresent);
  const absent = itemRuns.filter((run) => !run.outcome?.targetPresent);
  return {
    trials: completed.length,
    taskSuccessRate: completed.length ? completed.filter((run) => run.outcome?.taskCompleted).length / completed.length : null,
    itemMissRate: present.length ? present.filter((run) => !run.outcome?.found).length / present.length : null,
    itemFalsePositiveRate: absent.length ? absent.filter((run) => run.outcome?.found).length / absent.length : null,
    usefulAnswerP50Ms: percentile(usefulAnswerMs, 50),
    usefulAnswerP90Ms: percentile(usefulAnswerMs, 90),
    modelP50Ms: percentile(modelMs, 50),
  };
}
