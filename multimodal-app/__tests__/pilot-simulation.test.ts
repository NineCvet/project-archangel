import { answerOffline, type AssistantContext } from '../lib/assistantLogic';
import { summarizeRuns } from '../lib/experimentMetrics';
import { makeConversationPrompt } from '../lib/promptRegistry';
import { makeSearchFeedback, parseTarget, type SearchFeedback } from '../lib/searchLogic';
import type { Detection } from '../lib/vision';

const request = 'Find my Stanley Cup';
const context: AssistantContext = {
  rooms: [
    { id: 'bedroom', userId: 'pilot', name: 'Bedroom', description: 'Desk by the window',
      lastScannedAt: null, itemCount: 1 },
    { id: 'kitchen', userId: 'pilot', name: 'Kitchen', description: 'Shelf by the sink',
      lastScannedAt: null, itemCount: 0 },
  ],
  items: [{
    id: 'cup',
    userId: 'pilot',
    roomId: 'bedroom',
    name: 'Stanley Cup',
    notes: '',
    likelyZone: 'Desk',
    imageUri: null,
    lookupCount: 0,
    lastLookedForAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
  scans: [],
};

function detection(label: string, score: number, x = 0.45, y = 0.4, size = 0.15): Detection {
  return { label, score, x, y, width: size, height: size };
}

// Simulated detector responses. The scores and boxes exercise branches of the
// guidance logic and are not measurements from a model, image, or device.
const scenes: {
  id: string;
  targetPresent: boolean;
  detections: Detection[];
  expectedKind: SearchFeedback['kind'];
  expectedLabel: string | null;
  expectedReply: RegExp;
}[] = [
  {
    id: 'cup-visible-01', targetPresent: true,
    detections: [detection('cup', 0.92)],
    expectedKind: 'likely', expectedLabel: 'cup',
    expectedReply: /may see a cup.*center.*confirm/i,
  },
  {
    id: 'cup-visible-02', targetPresent: true,
    detections: [detection('keyboard', 0.97), detection('cup', 0.52, 0.12, 0.45)],
    expectedKind: 'uncertain', expectedLabel: 'cup',
    expectedReply: /may have found a cup.*uncertain.*scan again/i,
  },
  {
    id: 'cup-visible-03', targetPresent: true,
    detections: [detection('cup', 0.72, 0.68, 0.14, 0.06)],
    expectedKind: 'likely', expectedLabel: 'cup',
    expectedReply: /may see a cup in the right, upper part of the camera view.*confirm/i,
  },
  {
    id: 'cup-visible-04', targetPresent: true,
    detections: [
      detection('cup', 0.77, 0.15), detection('bottle', 0.88, 0.68),
      detection('cup', 0.65), detection('bottle', 0.61, 0.4, 0.7),
    ],
    expectedKind: 'likely', expectedLabel: 'bottle',
    expectedReply: /may see a bottle.*right.*confirm/i,
  },
  {
    id: 'cup-visible-05', targetPresent: true,
    detections: [detection('cup', 0.44)],
    expectedKind: 'absent', expectedLabel: null,
    expectedReply: /could not reliably identify a cup.*scan again/i,
  },
  {
    id: 'cup-absent-01', targetPresent: false,
    detections: [],
    expectedKind: 'absent', expectedLabel: null,
    expectedReply: /could not reliably identify a cup in this image/i,
  },
  {
    id: 'cup-absent-02', targetPresent: false,
    detections: [detection('cup', 0.97)],
    expectedKind: 'likely', expectedLabel: 'cup',
    expectedReply: /may see a cup.*check and confirm/i,
  },
  {
    id: 'cup-absent-03', targetPresent: false,
    detections: [detection('laptop', 0.91), detection('keyboard', 0.89)],
    expectedKind: 'absent', expectedLabel: null,
    expectedReply: /could not reliably identify a cup in this image/i,
  },
  {
    id: 'cup-memory-01', targetPresent: false,
    detections: [detection('keyboard', 0.82)],
    expectedKind: 'absent', expectedLabel: null,
    expectedReply: /could not reliably identify a cup in this image/i,
  },
  {
    id: 'cup-memory-02', targetPresent: true,
    detections: [detection('cup', 0.82, 0.71, 0.11)],
    expectedKind: 'likely', expectedLabel: 'cup',
    expectedReply: /may see a cup in the right, upper part of the camera view.*confirm/i,
  },
];

const conversations = [
  {
    id: 'talk-memory-01',
    question: 'Where did I last save my Stanley Cup?',
    expected: /Stanley Cup was last saved in Bedroom, Desk.*saved memory, not a current sighting/i,
  },
  {
    id: 'talk-current-01',
    question: 'Can you see my Stanley Cup now?',
    expected: /last saved in Bedroom, Desk.*cannot verify where it is now without a fresh camera scan/i,
  },
  {
    id: 'talk-followup-01',
    question: 'What should I try next if it is not on the desk?',
    expected: /choose Find item for a camera scan/i,
  },
  {
    id: 'talk-room-01',
    question: 'Which room did I save for the cup?',
    expected: /Stanley Cup was last saved in Bedroom, Desk\b/i,
  },
  {
    id: 'talk-uncertain-01',
    question: 'Is the path to the shelf safe?',
    expected: /cannot verify whether a walking route is safe/i,
  },
];

describe('pilot simulation using detector response fixtures', () => {
  test.each(scenes)('$id', ({ detections, expectedKind, expectedLabel, expectedReply }) => {
    const target = parseTarget(request);
    expect(target).toBe('cup');
    const feedback = makeSearchFeedback(detections, target!, ['bottle']);

    expect(feedback.kind).toBe(expectedKind);
    expect(feedback.detection?.label ?? null).toBe(expectedLabel);
    expect(feedback.message).toMatch(expectedReply);
    expect(feedback.message).not.toMatch(/Stanley|\b(?:desk|shelf|meters?|feet)\b/i);
  });

  test('saved location stays a past observation while replaying conflicting evidence', () => {
    const remembered = answerOffline(conversations[0].question, context);
    const emptyDesk = scenes.find(({ id }) => id === 'cup-memory-01')!;
    const visibleOnShelf = scenes.find(({ id }) => id === 'cup-memory-02')!;
    expect(remembered.text).toMatch(/Bedroom, Desk.*saved memory, not a current sighting/i);
    expect(makeSearchFeedback(emptyDesk.detections, 'cup').kind).toBe('absent');
    expect(makeSearchFeedback(visibleOnShelf.detections, 'cup').message)
      .toMatch(/may see a cup in the right, upper part of the camera view/i);
    expect(context.items[0].likelyZone).toBe('Desk');
  });

  test('Test Lab summary leaves confirmation and phone timing blank for simulated detections', () => {
    const summary = summarizeRuns(scenes.map(({ targetPresent }) => ({
      task: 'item',
      events: [],
      outcome: { targetPresent, notes: 'Simulated detector response. No user confirmation or device timing.' },
    })));

    expect(summary).toMatchObject({
      trials: 10,
      itemMissRate: null,
      itemFalsePositiveRate: null,
      usefulAnswerP50Ms: null,
      modelP50Ms: null,
    });
  });
});

describe('pilot simulation using typed questions and saved records', () => {
  test.each(conversations)('$id', ({ question, expected }) => {
    expect(answerOffline(question, context, { ageBand: 'adult' }).text).toMatch(expected);
  });

  test('a saved room name does not displace walking-safety guidance for a child', () => {
    const reply = answerOffline('Can I safely walk through the Bedroom?', context, { ageBand: 'child' });
    expect(reply.text).toMatch(/cannot tell whether it is safe to walk.*ask a trusted adult/i);
    expect(reply.roomId).toBeUndefined();
  });

  test('a saved-room question about an ambiguous item asks the user to clarify', () => {
    const reply = answerOffline('Which room did I save for the cup?', {
      ...context,
      items: [
        ...context.items,
        { ...context.items[0], id: 'travel-cup', name: 'Travel Cup', roomId: 'kitchen', likelyZone: 'Shelf' },
      ],
    });
    expect(reply.text).toMatch(/more than one saved item.*which one do you mean/i);
    expect(reply.roomId).toBeUndefined();
    expect(reply.itemName).toBeUndefined();
  });

  test('the conversation prompt treats saved records as past data', () => {
    const prompt = makeConversationPrompt(conversations[1].question, context, []);
    expect(prompt.system).toMatch(/saved records are past observations, never current sightings/i);
    expect(prompt.system).toMatch(/Stanley Cup \| saved room: Bedroom \| saved zone: Desk/i);
    expect(prompt.system).not.toContain('<current_camera_evidence>');
  });
});
