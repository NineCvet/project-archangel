import type { VisualEvidence } from './localLlm';
import type { MemoryItem } from './types';
import type { Detection } from './vision';

// The bundled EfficientDet-Lite0 model is trained on these COCO categories.
export const COCO_LABELS = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat',
  'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat',
  'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack',
  'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball',
  'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket',
  'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple',
  'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair',
  'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse',
  'remote', 'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink',
  'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier',
  'toothbrush',
] as const;

const categoryAliases: Record<string, string> = {
  phone: 'cell phone', cellphone: 'cell phone', mobile: 'cell phone',
  mobilephone: 'cell phone', television: 'tv', sofa: 'couch', rucksack: 'backpack',
  pack: 'backpack', purse: 'handbag', computer: 'laptop', notebook: 'laptop',
  mug: 'cup', tumbler: 'cup', thermos: 'bottle', thermoses: 'bottle',
};

const namedAliases: Record<string, string> = {
  'stanley cup': 'cup', 'stanley tumbler': 'cup', 'stanley bottle': 'bottle', 'stanley thermos': 'bottle',
};
const isStanleyDrinkware = (name: string) => Object.prototype.hasOwnProperty.call(namedAliases, name);

function clean(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function requestedItemName(input: string): string {
  let value = clean(input).replace(
    /^(?:please\s+)?(?:can you\s+)?(?:help me\s+)?(?:find|locate|look for|search for|where is|where s|where are)\s+/,
    ''
  );
  return value.replace(/^(?:my|the|a|an)\s+/, '').replace(/\s+(?:please|for me)$/, '').trim();
}

function categoryName(name: string): string | null {
  let value = Object.prototype.hasOwnProperty.call(categoryAliases, name) ? categoryAliases[name] : name;
  if (value.endsWith('s') && COCO_LABELS.includes(value.slice(0, -1) as never)) value = value.slice(0, -1);
  return COCO_LABELS.includes(value as never) ? value : null;
}

export function parseTarget(input: string): string | null {
  const name = requestedItemName(input);
  return isStanleyDrinkware(name) ? namedAliases[name] : categoryName(name);
}

export function resolveSavedItemMatches(items: MemoryItem[], input: string): { matches: MemoryItem[]; ambiguous: boolean } {
  const name = requestedItemName(input);
  if (!name) return { matches: [], ambiguous: false };
  const exact = items.filter((item) => requestedItemName(item.name) === name);
  if (exact.length || !isStanleyDrinkware(name)) {
    return { matches: exact.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ambiguous: false };
  }
  const alternatives = items.filter((item) => isStanleyDrinkware(requestedItemName(item.name)));
  if (new Set(alternatives.map((item) => requestedItemName(item.name))).size > 1) return { matches: [], ambiguous: true };
  return { matches: alternatives.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ambiguous: false };
}

export function isSpecificItemSearch(itemName: string, target?: string | null): boolean {
  const name = requestedItemName(itemName);
  if (!name || categoryName(name)) return false;
  return /\bstanley\b/.test(name) || Boolean(target && name !== clean(target));
}

function itemNameForReply(itemName: string): string {
  const name = requestedItemName(itemName).replace(/\bstanley\b/g, 'Stanley');
  return name || 'item';
}

function unverifiedItemReply(itemName: string): string {
  return `I cannot verify whether your ${itemNameForReply(itemName)} is visible. Try a closer view with its identifying mark in frame.`;
}

export function qualifyVisualItemReply(reply: string, itemName: string, target: string): string {
  if (isSpecificItemSearch(itemName, target)) return unverifiedItemReply(itemName);
  const text = ` ${clean(reply)} `;
  const labels = [clean(itemName), clean(target)].filter(Boolean);
  if (labels.some((label) => text.includes(` ${label} `) || text.includes(` ${label}s `))) return reply;
  return `I cannot tell whether the ${itemName} is visible in this image. ${reply}`;
}

export function makeSpecificItemQuestion(itemName: string, target?: string | null): string {
  const name = requestedItemName(itemName);
  const category = (target && categoryName(target)) || parseTarget(name) || 'object';
  const container = name.match(/\b(thermos|bottle)$/)?.[1];
  const subject = container === 'thermos' ? 'a thermos or bottle' :
    container === 'bottle' ? 'a bottle' : category === 'cup' ? 'a cup or bottle' : `a ${category}`;
  return `${subject}. Copy exact readable text on it into evidence. Otherwise say uncertain.`;
}

function identifyingMark(name: string, target?: string | null): string {
  if (/\bstanley\b/.test(name)) return 'stanley';
  const words = name.split(' ');
  for (let i = 1; i < words.length; i += 1) {
    if (target && categoryName(words.slice(i).join(' ')) === target) return words.slice(0, i).join(' ');
  }
  return name;
}

export function describeSpecificVisualItemEvidence(evidence: VisualEvidence, itemName: string, target?: string | null):
{ message: string; canConfirm: boolean } {
  const name = requestedItemName(itemName);
  const category = target || parseTarget(name);
  const mark = identifyingMark(name, category);
  const label = requestedItemName(evidence.objectLabel);
  const matchesStanleyBottle = category === 'bottle' && namedAliases[name] === category && categoryName(label) === category;
  const matchesObject = label === name || label === mark || matchesStanleyBottle ||
    (Boolean(category) && parseTarget(label) === category && identifyingMark(label, category) === mark);
  if (isSpecificItemSearch(itemName, target) && evidence.uncertainty === 'present' && matchesObject &&
      mark && clean(evidence.evidence) === mark) {
    return {
      message: `I may have found your ${itemNameForReply(itemName)}. Check its identifying mark to confirm.`,
      canConfirm: true,
    };
  }
  return { message: unverifiedItemReply(itemName), canConfirm: false };
}

export function findTarget(detections: Detection[], target: string): Detection | null {
  return detections
    .filter((d) => d.label.toLowerCase() === target && d.score >= 0.45)
    .sort((a, b) => b.score - a.score)[0] ?? null;
}

export function describePosition(detection: Detection): string {
  const centerX = detection.x + detection.width / 2;
  const centerY = detection.y + detection.height / 2;
  const horizontal = centerX < 0.38 ? 'left' : centerX > 0.62 ? 'right' : 'center';
  const vertical = centerY < 0.36 ? 'upper' : centerY > 0.68 ? 'lower' : 'middle';
  return `${horizontal}, ${vertical} part of the camera view`;
}

export type SearchFeedback = { kind: 'likely' | 'uncertain' | 'absent'; message: string; detection: Detection | null };

export function makeSearchFeedback(detections: Detection[], target: string, alternatives: string[] = [],
  itemName = target): SearchFeedback {
  const match = [target, ...alternatives].map((label) => findTarget(detections, label))
    .filter((detection): detection is Detection => detection != null)
    .sort((a, b) => b.score - a.score)[0] ?? null;
  if (isSpecificItemSearch(itemName, target)) {
    return {
      kind: match ? 'uncertain' : 'absent',
      detection: null,
      message: `${match ? `This image may contain a ${match.label}. ` : ''}${unverifiedItemReply(itemName)}`,
    };
  }
  if (!match) {
    return {
      kind: 'absent', detection: null,
      message: `I could not reliably identify a ${target} in this image. Move the phone slowly and scan again.`,
    };
  }
  const position = describePosition(match);
  const likely = match.score >= 0.65;
  return {
    kind: likely ? 'likely' : 'uncertain', detection: match,
    message: likely
      ? `I may see a ${match.label} in the ${position}. Please check and confirm.`
      : `I may have found a ${match.label} in the ${position}, but the match is uncertain. Scan again or check it yourself.`,
  };
}

export function makeSceneSummary(detections: Detection[]): string {
  const visible = detections
    .filter((d) => d.score >= 0.5 && COCO_LABELS.includes(d.label as never))
    .sort((a, b) => b.score - a.score);
  if (!visible.length) return 'I cannot identify objects in this image. Try another angle or better lighting. This is not a safety check.';
  const labels = [...new Set(visible.map((d) => d.label))].slice(0, 5);
  const base = `I may see ${labels.join(', ')}. This is an image summary, not a safety check.`;
  return labels.includes('person') ? `${base} A person may be present.` : base;
}
