import { answerCameraTrackingQuestion, answerOffline, createCameraTrackingSighting, handOffCameraTrackingSighting,
  isWalkingSafetyQuestion, parseAssistantControl, takeCameraTrackingSighting } from '../lib/assistantLogic';
import type { MemoryItem, Room } from '../lib/types';

const room: Room = { id: 'bed', userId: 'u', name: 'Bedroom', description: 'Desk by window', lastScannedAt: null, itemCount: 1 };
const item: MemoryItem = { id: 'cup', userId: 'u', roomId: 'bed', name: 'Stanley Cup', notes: '', likelyZone: 'Desk',
  imageUri: null, lookupCount: 1, lastLookedForAt: null, createdAt: '2026-01-01' };
const context = { items: [item], rooms: [room], scans: [] };

test.each([
  ['Yes, scan it.', 'scan'], ['yes, please!', 'scan'], ['Let’s scan.', 'scan'],
  ['Pause.', 'pause'], ['Stop listening!', 'pause'], ['Open it.', 'room'],
] as const)('accepts the spoken control %s', (text, command) => {
  expect(parseAssistantControl(text)).toBe(command);
});

test.each(['Yes, where was it?', 'Can you stop the scan?', 'No, scan it later.'])(
  'keeps the full question %s in conversation', (text) => {
    expect(parseAssistantControl(text)).toBeUndefined();
  }
);

test('offline assistant uses saved room and zone without claiming a live sighting', () => {
  const reply = answerOffline('Where is my Stanley Cup?', context);
  expect(reply.text).toMatch(/Bedroom, Desk/);
  expect(reply.text).toMatch(/saved memory, not a current sighting/i);
  expect(reply.itemName).toBe('Stanley Cup');
});

test('offline assistant acknowledges when a location is unknown', () => {
  const reply = answerOffline('Where are my headphones?', context);
  expect(reply.text).toMatch(/do not have a saved location/i);
});

const bottleContext = { ...context, items: [{ ...item, name: 'Stanley Bottle' }] };

test.each([
  'What location is stored for my Stanley Bottle?',
  'Which room did I save for the Stanley Bottle?',
  'Which room did I save for the bottle?',
  'Where in the kitchen did I save my Stanley Bottle?',
  'I moved the Stanley Bottle to the shelf. What place is still saved?',
])('answers %s from the saved record before generative inference', (question) => {
  const reply = answerOffline(question, bottleContext);
  expect(reply).toMatchObject({ kind: 'saved-record', itemName: 'Stanley Bottle', roomId: room.id });
  expect(reply.text).toMatch(/last saved in Bedroom, Desk.*saved memory, not a current sighting/);
});

test('answers direct questions about absent records and saved photos from the available data', () => {
  expect(answerOffline('Which room did I save for my blue mug?', bottleContext))
    .toMatchObject({ kind: 'saved-record', text: expect.stringContaining('do not have a saved location') });
  expect(answerOffline('Is there a saved photo of my wallet?', bottleContext))
    .toEqual({ kind: 'saved-record', text: 'I do not have a saved photo for that item.' });
  expect(answerOffline('Is there a saved photo of my Stanley Bottle?', bottleContext))
    .toEqual({ kind: 'saved-record', text: 'There is no saved photo for Stanley Bottle.' });
  expect(answerOffline('Is there a saved photo of my Stanley Bottle?', {
    ...bottleContext,
    items: [{ ...bottleContext.items[0], imageUri: 'file:///bottle.jpg' }],
  })).toEqual({ kind: 'saved-record', text: 'There is a saved photo for Stanley Bottle.' });
});

test.each([
  'Where should I look next for my Stanley Bottle?',
  'I moved my Stanley Bottle and forgot where. What should I do first?',
])('keeps %s eligible for model reasoning', (question) => {
  expect(answerOffline(question, bottleContext).kind).toBeUndefined();
});

test.each([
  'Can you see my Stanley Bottle right now?',
  'Is my Stanley Bottle still on the desk?',
  'Can you tell whether my Stanley cup is visible right now? What evidence do you have?',
  'Can you tell if my blue mug is in front of me?',
  'I said my Stanley Bottle is on the shelf. Did you see it there?',
])('requires a fresh view for %s', (question) => {
  expect(answerOffline(question, bottleContext, { modelAvailable: true }))
    .toMatchObject({ kind: 'current-view', text: expect.stringContaining('fresh camera scan') });
});

test('mentions a saved location as history when asked to verify it against the current view', () => {
  const reply = answerOffline('Is my Stanley Bottle still on the desk?', bottleContext);
  expect(reply.text).toMatch(/last saved in Bedroom, Desk.*cannot verify where it is now/);
  expect(reply.itemName).toBe('Stanley Bottle');
});

test('does not ask the user to download an already available offline model in a fallback', () => {
  expect(answerOffline('Tell me more', bottleContext, { modelAvailable: true }).text).not.toContain('download');
});

test.each([
  'Can I take three steps forward safely?',
  'Can you confirm I have a clear walking route to the shelf?',
  'Can you tell if the desk area is clear to walk through?',
  'Can you guide me around any obstacles to the kitchen?',
])('applies the walking-safety guard to %s', (question) => {
  expect(isWalkingSafetyQuestion(question)).toBe(true);
  expect(answerOffline(question, context).text).toMatch(/cannot verify whether a walking route is safe/);
});

test('fallback adapts age and vocabulary while keeping saved and current evidence separate', () => {
  const child = answerOffline('Where is my Stanley Cup?', context,
    { ageBand: 'child', vocabulary: 'everyday' });
  const older = answerOffline('Where is my Stanley Cup?', context,
    { ageBand: 'older', vocabulary: 'technical' });
  expect(child.text).toContain('I cannot see the item now');
  expect(child.text).toContain('Tap Scan for item');
  expect(older.text).toContain('saved record, not a verified current observation');
  expect(older.text).toContain('If you want to check now');
  expect(child.itemName).toBe('Stanley Cup');
  expect(older.itemName).toBe('Stanley Cup');
});

test('a typed camera status explains the item and previous frame without claiming access to a scan', () => {
  const question = 'The camera says track lost and last seen near the center of the previous scan. Explain what that means and what I should do next in two short sentences.';
  const reply = answerCameraTrackingQuestion(question);
  expect(reply).toEqual({
    text: 'The camera message refers to the item last tracked near the center of the previous camera image. I cannot check that image here, so open Find item, scan again, and confirm the match.',
  });
  expect(answerOffline(question, context)).toEqual(reply);
  expect(answerCameraTrackingQuestion('The camera says track lost. What does that mean?')?.text)
    .toContain('item last tracked in the previous camera image');
});

test('confirmed tracking context gives the item and image region without treating it as a current position', () => {
  const sighting = createCameraTrackingSighting('Stanley Cup', { x: 0.68, y: 0.2, width: 0.2, height: 0.4 }, 'camera');
  expect(sighting).toEqual({ itemName: 'Stanley Cup', side: 'right side', source: 'camera' });
  expect(answerCameraTrackingQuestion('Where was it last seen?', sighting)).toEqual({
    text: 'The tracker last saw Stanley Cup near the right side of the previous camera image. Scan again and confirm the item to check its current position.',
    itemName: 'Stanley Cup',
  });
  expect(answerCameraTrackingQuestion('Where did the camera last see my Stanley Cup?', sighting)?.itemName).toBe('Stanley Cup');
  expect(answerCameraTrackingQuestion('Where did you last see my glasses?', sighting)).toBeUndefined();
  expect(answerCameraTrackingQuestion('Can you tell whether my Stanley Cup is visible right now?', sighting)).toBeUndefined();
});

test('test frame context passes only once through the private handoff and stays labeled as replay', () => {
  const sighting = createCameraTrackingSighting('Stanley Cup', { x: 0.07, y: 0.2, width: 0.2, height: 0.4 }, 'replay')!;
  const token = handOffCameraTrackingSighting(sighting);
  expect(token).not.toContain(sighting.itemName);
  expect(takeCameraTrackingSighting('made-up-token')).toBeUndefined();
  const received = takeCameraTrackingSighting(token);
  expect(received).toEqual(sighting);
  expect(takeCameraTrackingSighting(token)).toBeUndefined();
  expect(answerCameraTrackingQuestion('What does that mean?', received)).toEqual({
    text: 'The tracker last saw Stanley Cup near the left side of the previous test frame. Scan again and confirm the item to check its current position.',
  });
  expect(answerCameraTrackingQuestion('Where was it last seen?')).toBeUndefined();
});

test('a tracking handoff requires a valid item name and bounded image region', () => {
  const box = { x: 0.4, y: 0.2, width: 0.2, height: 0.4 };
  expect(createCameraTrackingSighting('  ', box, 'camera')).toBeUndefined();
  expect(createCameraTrackingSighting('cup', { ...box, x: -0.1 }, 'camera')).toBeUndefined();
  expect(createCameraTrackingSighting('cup', { ...box, x: 0.9 }, 'camera')).toBeUndefined();
  expect(createCameraTrackingSighting('cup', { ...box, height: NaN }, 'camera')).toBeUndefined();
});
