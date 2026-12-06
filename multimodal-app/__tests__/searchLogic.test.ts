import * as FileSystem from 'expo-file-system';
import { NativeModules, Platform } from 'react-native';

import { getSavedPhotoReferenceItems, getSavedPhotoReferences, photographedMarkCandidate } from '../lib/photoMatch';
import {
  describePosition, describeSpecificVisualItemEvidence, findTarget, isSpecificItemSearch, makeSceneSummary,
  makeSearchFeedback, makeSpecificItemQuestion, parseTarget, qualifyVisualItemReply, requestedItemName, resolveSavedItemMatches,
} from '../lib/searchLogic';
import type { MemoryItem } from '../lib/types';
import { createVisualDetailCrop, selectVisualDetailRegion } from '../lib/visualCrop';
import type { Detection } from '../lib/vision';

jest.mock('expo-file-system', () => ({ deleteAsync: jest.fn().mockResolvedValue(undefined) }));

const detection = (label: string, score: number, x = 0.05, y = 0.2): Detection => ({
  label, score, x, y, width: 0.2, height: 0.2,
});

describe('spoken request parsing', () => {
  test.each([
    ['Where is my backpack?', 'backpack'],
    ["Where's my backpack?", 'backpack'],
    ['Please find my phone', 'cell phone'],
    ['look for the orange', 'orange'],
    ['Find my Stanley Cup', 'cup'],
    ['Find my Stanley tumbler', 'cup'],
    ['Where is my Stanley bottle?', 'bottle'],
    ['Find my Stanley thermos', 'bottle'],
    ['Find a thermos', 'bottle'],
    ['Find a bottle', 'bottle'],
  ])('%s resolves to %s', (request, expected) => {
    expect(parseTarget(request)).toBe(expected);
  });

  test('does not silently map an unsupported personal object to another class', () => {
    expect(parseTarget('find my headphones')).toBeNull();
  });

  test('keeps the personal item name separate from the detector category', () => {
    expect(requestedItemName('Where is my Stanley Cup?')).toBe('stanley cup');
    expect(parseTarget('Where is my Stanley Cup?')).toBe('cup');
  });
});

describe('saved drinkware names', () => {
  const saved = (id: string, name: string, day: string, imageUri: string | null = id + '.jpg'): MemoryItem => ({
    id, name, imageUri, createdAt: '2026-12-' + day, userId: 'user', roomId: null,
    likelyZone: '', notes: '', lookupCount: 0, lastLookedForAt: null,
  });
  const cup = saved('cup', 'Stanley Cup', '01');

  test('bottle and thermos aliases find one saved Stanley name and use its ordered photo references', () => {
    const newerCup = saved('new-cup', 'Stanley Cup', '02');
    const duplicatePhoto = saved('duplicate', 'Stanley Cup', '01', newerCup.imageUri);
    const items = [cup, newerCup, duplicatePhoto, saved('water', 'Bottle', '03')];
    for (const term of ['Stanley bottle', 'Stanley thermos']) {
      expect(resolveSavedItemMatches(items, 'Find my ' + term).matches[0]?.name).toBe('Stanley Cup');
      expect(getSavedPhotoReferenceItems(items, term).map(({ id }) => id)).toEqual(['new-cup', 'cup']);
      expect(getSavedPhotoReferences(items, term)).toEqual(['new-cup.jpg', 'cup.jpg']);
      expect(requestedItemName('Find my ' + term)).toBe(term.toLowerCase());
    }
    expect(getSavedPhotoReferences([cup], 'bottle')).toEqual([]);
    expect(getSavedPhotoReferences([cup], 'thermos')).toEqual([]);
  });

  test('exact saved names win and multiple differently named alternatives stay ambiguous', () => {
    const bottle = saved('bottle', 'Stanley Bottle', '02');
    expect(getSavedPhotoReferences([cup, bottle], 'Stanley cup')).toEqual(['cup.jpg']);
    expect(getSavedPhotoReferences([cup, bottle], 'Stanley bottle')).toEqual(['bottle.jpg']);
    expect(resolveSavedItemMatches([cup, bottle], 'Stanley thermos')).toEqual({ matches: [], ambiguous: true });
    expect(getSavedPhotoReferences([cup, bottle], 'Stanley thermos')).toEqual([]);
    expect(getSavedPhotoReferences([cup, saved('thermos', 'Stanley Thermos', '03', null)], 'Stanley thermos')).toEqual([]);
  });
});

describe('guidance safety', () => {
  test('a visual scene description that ignores the requested object states uncertainty', () => {
    const reply = 'There is a cat and a dog.';
    expect(qualifyVisualItemReply(reply, 'backpack', 'backpack'))
      .toBe(`I cannot tell whether the backpack is visible in this image. ${reply}`);
    expect(qualifyVisualItemReply('A cupboard is ahead.', 'Stanley Cup', 'cup')).toMatch(/^I cannot verify/);
  });

  test('generic category replies retain their original wording', () => {
    expect(qualifyVisualItemReply('There is no backpack visible.', 'backpack', 'backpack'))
      .toBe('There is no backpack visible.');
    expect(qualifyVisualItemReply('I see two cups on the right.', 'mug', 'cup'))
      .toBe('I see two cups on the right.');
  });

  test('a named item requires more than a generic visual class or a free-text identity claim', () => {
    expect(qualifyVisualItemReply('I see two cups on the right.', 'Stanley Cup', 'cup'))
      .toMatch(/^I cannot verify whether your Stanley cup is visible\./);
    expect(qualifyVisualItemReply('Your Stanley Cup is on the right.', 'Stanley Cup', 'cup'))
      .not.toMatch(/right|ahead/);
  });

  test('selects the highest scoring instance of the requested object', () => {
    expect(findTarget([
      detection('cup', 0.9), detection('backpack', 0.5), detection('backpack', 0.8),
    ], 'backpack')?.score).toBe(0.8);
  });

  test('never treats a different detected object as the requested object', () => {
    const feedback = makeSearchFeedback([detection('handbag', 0.95)], 'backpack');
    expect(feedback.kind).toBe('absent');
    expect(feedback.detection).toBeNull();
  });

  test('generic searches retain category-alternative location guidance', () => {
    const feedback = makeSearchFeedback([detection('bottle', 0.78)], 'cup', ['bottle']);
    expect(feedback.kind).toBe('likely');
    expect(feedback.message).toMatch(/may see a bottle.*check and confirm/i);
  });

  test('a high-confidence category match gives no location or confirmation for a named item', () => {
    const feedback = makeSearchFeedback([detection('bottle', 0.99)], 'cup', ['bottle'], 'Stanley tumbler');
    expect(feedback.kind).toBe('uncertain');
    expect(feedback.detection).toBeNull();
    expect(feedback.message).toMatch(/may contain a bottle.*cannot verify whether your Stanley tumbler/i);
    expect(feedback.message).not.toMatch(/left|right|check and confirm/);
  });

  test('uncertain detections ask the user to verify', () => {
    const feedback = makeSearchFeedback([detection('backpack', 0.54)], 'backpack');
    expect(feedback.kind).toBe('uncertain');
    expect(feedback.message).toMatch(/uncertain/i);
  });

  test('direction describes only the camera image, not real-world distance', () => {
    const phrase = describePosition(detection('backpack', 0.8));
    expect(phrase).toMatch(/left.*upper.*camera view/);
    expect(phrase).not.toMatch(/meter|centimeter/);
  });

  test('scene description always states the safety limitation', () => {
    expect(makeSceneSummary([detection('person', 0.9), detection('chair', 0.8)]))
      .toMatch(/not a safety check/i);
    expect(makeSceneSummary([])).toMatch(/not a safety check/i);
  });
});

describe('specific visual evidence', () => {
  test('recognizes named searches while preserving generic labels and aliases', () => {
    expect(isSpecificItemSearch('Find my Stanley Cup', 'cup')).toBe(true);
    expect(isSpecificItemSearch('Find my Stanley bottle', 'bottle')).toBe(true);
    expect(isSpecificItemSearch('Find my Stanley thermos', 'bottle')).toBe(true);
    expect(isSpecificItemSearch('Find my thermos', 'bottle')).toBe(false);
    expect(isSpecificItemSearch('Find my bottle', 'bottle')).toBe(false);
    expect(isSpecificItemSearch('Find the pale pink Stanley', null)).toBe(true);
    expect(isSpecificItemSearch('Find my red backpack', 'backpack')).toBe(true);
    expect(isSpecificItemSearch('Find my backpack', 'backpack')).toBe(false);
    expect(isSpecificItemSearch('my mug', 'cup')).toBe(false);
    expect(isSpecificItemSearch('headphones', null)).toBe(false);
    expect(isSpecificItemSearch('my cell phone', 'cell phone')).toBe(false);
  });

  test('the identity question requests a visible mark without supplying the expected text', () => {
    const question = makeSpecificItemQuestion(`my Stanley cup ${'near the back of the room '.repeat(10)}`, 'cup');
    expect(question.length).toBeLessThanOrEqual(100);
    expect(question).toMatch(/^a cup or bottle.*Copy exact readable text on it into evidence/);
    expect(question).not.toMatch(/stanley|back of the room/i);
  });

  test.each([
    ['Stanley bottle', 'a bottle'],
    ['Stanley thermos', 'a thermos or bottle'],
  ])('the structured visual prompt for %s uses %s and withholds brand text', (request, subject) => {
    expect(makeSpecificItemQuestion(request, parseTarget(request)))
      .toBe(subject + '. Copy exact readable text on it into evidence. Otherwise say uncertain.');
  });

  test.each(['bottle', 'thermos'])('a %s label can carry the brand in its visual evidence', (container) => {
    const request = `Stanley ${container}`;
    const verdict = describeSpecificVisualItemEvidence({
      objectLabel: container, evidence: 'Stanley', uncertainty: 'present', region: 'top',
    }, request, parseTarget(request));
    expect(verdict).toEqual({
      canConfirm: true, message: `I may have found your ${request}. Check its identifying mark to confirm.`,
    });
  });

  test.each([
    ['Stanley cup', 'STANLEY', 'present'],
    ['YETI bottle', 'STANLEY', 'present'],
    ['thermos', 'MELAN', 'present'],
    ['bottle', 'Stanley? unreadable', 'present'],
    ['thermos', 'STANLEY', 'uncertain'],
    ['bottle', 'STANLEY', 'absent'],
  ] as const)('withholds an alert for %s with evidence %s and visibility %s', (objectLabel, evidence, uncertainty) => {
    const verdict = describeSpecificVisualItemEvidence({
      objectLabel, evidence, uncertainty, region: 'right',
    }, 'Stanley thermos', 'bottle');
    expect(verdict.canConfirm).toBe(false);
  });

  test.each([
    ['cup', 'STANLEY'],
    ['Stanley cup', 'pale cup'],
    ['Stanley cup', 'I cannot read STANLEY here'],
    ['Stanley cup', 'STANLEY not visible'],
    ['Stanley cup', ''],
  ])('a claim about %s with evidence %s gives no identity or directional hint', (objectLabel, evidence) => {
    const verdict = describeSpecificVisualItemEvidence({ objectLabel, evidence, uncertainty: 'present', region: 'right' },
      'Stanley cup', 'cup');
    expect(verdict.canConfirm).toBe(false);
    expect(verdict.message).toMatch(/cannot verify/);
    expect(verdict.message).not.toMatch(/left|right/);
  });

  test('matching item and legible mark evidence permits confirmation, without giving a direction', () => {
    const evidence = { objectLabel: 'Stanley tumbler', evidence: 'STANLEY', region: 'left' };
    const possible = describeSpecificVisualItemEvidence({ ...evidence, uncertainty: 'present' }, 'Stanley cup', 'cup');
    expect(possible).toEqual({ canConfirm: true,
      message: 'I may have found your Stanley cup. Check its identifying mark to confirm.' });
    expect(describeSpecificVisualItemEvidence({ ...evidence, uncertainty: 'uncertain' }, 'Stanley cup', 'cup').canConfirm)
      .toBe(false);
    expect(describeSpecificVisualItemEvidence({ ...evidence, uncertainty: 'absent' }, 'Stanley cup', 'cup').canConfirm)
      .toBe(false);
  });
});

describe('saved mark verification for visual models', () => {
  const candidateRegion = { x: 0.21, y: 0.13, width: 0.59, height: 0.7 };
  const verified = { advisory: true, status: 'checked' as const, candidateRegion, inferenceMs: 254 };

  test('allows an advisory within the verified candidate region', () => {
    expect(photographedMarkCandidate({ photographedMark: verified })).toEqual(candidateRegion);
  });

  test('withholds an advisory when a similar-looking region has no verified mark', () => {
    const lookalike = { possibleMatch: true, photographedMark: { ...verified, advisory: false } };
    expect(photographedMarkCandidate(lookalike)).toBeNull();
    expect(photographedMarkCandidate({ photographedMark: { ...verified, status: 'unavailable' } })).toBeNull();
    expect(photographedMarkCandidate({})).toBeNull();
  });

  test('withholds an advisory when there is no usable candidate region', () => {
    expect(photographedMarkCandidate({ photographedMark: { ...verified, candidateRegion: undefined } })).toBeNull();
    const outsideImage = { ...candidateRegion, width: 0.9 };
    expect(photographedMarkCandidate({ photographedMark: { ...verified, candidateRegion: outsideImage } })).toBeNull();
  });
});

describe('guided visual detail', () => {
  test('pads a single strong category candidate and clips to source bounds', () => {
    const region = selectVisualDetailRegion([detection('bottle', 0.9, 0.02, 0.03)], 'cup', ['bottle']);
    expect(region).toMatchObject({ x: 0, y: 0 });
    expect(region?.width).toBeCloseTo(0.29);
    expect(region?.height).toBeCloseTo(0.28);
  });

  test('competing, weak, and invalid candidates keep full-frame context', () => {
    expect(selectVisualDetailRegion([detection('cup', 0.7), detection('bottle', 0.9)], 'cup', ['bottle'])).toBeNull();
    expect(selectVisualDetailRegion([detection('cup', 0.64)], 'cup')).toBeNull();
    expect(selectVisualDetailRegion([detection('cup', 0.99, Number.NaN)], 'cup')).toBeNull();
  });

  test('native prep uses full-frame bounds and only disposes generated cache files', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const previous = NativeModules.ArchangelVision;
    const source = 'file:///input.png';
    const uri = 'file:///cache/archangel-detail-preview.png';
    const cropImage = jest.fn().mockResolvedValue({ uri, width: 126, height: 224 });
    NativeModules.ArchangelVision = { cropImage };
    try {
      const prepared = await createVisualDetailCrop(source, [], 'cup');
      expect(cropImage).toHaveBeenCalledWith(source, 0, 0, 1, 1);
      expect(prepared).toMatchObject({ uri, kind: 'full-frame', width: 126, height: 224 });
      await prepared?.dispose();
      expect(FileSystem.deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
      cropImage.mockResolvedValueOnce({ uri: source, width: 126, height: 224 });
      await expect(createVisualDetailCrop(source, [], 'cup')).resolves.toBeNull();
      cropImage.mockRejectedValueOnce(new Error('Unsupported format'));
      await expect(createVisualDetailCrop(source, [], 'cup')).resolves.toBeNull();
      expect(FileSystem.deleteAsync).not.toHaveBeenCalledWith(source, expect.anything());
    } finally {
      NativeModules.ArchangelVision = previous;
      platform.restore();
    }
  });
});
