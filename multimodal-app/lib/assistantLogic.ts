import { requestedItemName, resolveSavedItemMatches } from './searchLogic';
import type { PhotoRegion } from './photoMatch';
import type { MemoryItem, Room, RoomScan } from './types';

export type AssistantContext = { items: MemoryItem[]; rooms: Room[]; scans: RoomScan[] };
export type AssistantReply = { text: string; itemName?: string; roomId?: string; kind?: 'saved-record' | 'current-view' };
export type OfflineStyle = { ageBand?: 'child' | 'teen' | 'adult' | 'older';
  vocabulary?: 'everyday' | 'standard' | 'technical'; modelAvailable?: boolean };

export function parseAssistantControl(input: string): 'pause' | 'scan' | 'room' | undefined {
  const phrase = input.toLowerCase().replace(/['’]/g, '').replace(/[.,!?;:]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(?:stop|pause|quiet)(?: listening)?$/.test(phrase)) return 'pause';
  if (/^(?:yes(?: (?:please|scan it|please scan it))?|okay(?: scan it)?|scan it|lets scan)$/.test(phrase)) return 'scan';
  if (/^(?:show me|open it|open room)$/.test(phrase)) return 'room';
  return undefined;
}

export type CameraTrackingSighting = {
  itemName: string;
  side: 'left side' | 'center' | 'right side';
  source: 'camera' | 'replay';
};
let pendingSighting: { token: string; sighting: CameraTrackingSighting } | undefined;

export function cameraTrackingSide({ x, width }: Pick<PhotoRegion, 'x' | 'width'>): CameraTrackingSighting['side'] {
  const center = x + width / 2;
  return center < 0.34 ? 'left side' : center > 0.66 ? 'right side' : 'center';
}

export function createCameraTrackingSighting(itemName: string, region: PhotoRegion,
  source: CameraTrackingSighting['source']): CameraTrackingSighting | undefined {
  const { x, y, width, height } = region;
  const name = itemName.trim();
  if (!name || ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      width <= 0 || height <= 0 || x + width > 1.000001 || y + height > 1.000001) return undefined;
  return { itemName: name, side: cameraTrackingSide(region), source };
}

export function handOffCameraTrackingSighting(sighting: CameraTrackingSighting): string {
  const token = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  pendingSighting = { token, sighting };
  return token;
}

export function takeCameraTrackingSighting(token: unknown): CameraTrackingSighting | undefined {
  if (!pendingSighting || token !== pendingSighting.token) return undefined;
  const { sighting } = pendingSighting;
  pendingSighting = undefined;
  return sighting;
}

export function answerCameraTrackingQuestion(input: string, sighting?: CameraTrackingSighting): AssistantReply | undefined {
  const question = input.toLowerCase().replace(/\s+/g, ' ').trim();
  const quotedSide = question.match(/\blast seen near the (left side|center|right side) of (?:the )?(?:previous|last) (?:scan|frame|image)\b/)?.[1];
  const quotesTrackLoss = !!quotedSide || /(?:^|\b(?:camera|app) (?:says|said|shows) )["“']?track(?:ing)? (?:was |is )?lost\b/.test(question);
  const itemName = sighting ? requestedItemName(sighting.itemName) : '';
  const asksAboutItem = itemName && (' ' + requestedItemName(input) + ' ').includes(' ' + itemName + ' ') &&
    /\b(?:last seen|last see|last tracked|lost track)\b/.test(question);
  const asksAboutHandoff = /^(?:where (?:was|is) (?:it|the item) last seen|where did (?:you|the camera) last (?:see|track) (?:it|the item)|what (?:does (?:that|it|track lost) mean|should i do next)|explain (?:the )?last sighting)[?.!]*$/.test(question);
  if (sighting && (asksAboutItem || asksAboutHandoff)) {
    const frame = sighting.source === 'replay' ? 'test frame' : 'camera image';
    return {
      text: 'The tracker last saw ' + sighting.itemName + ' near the ' + sighting.side + ' of the previous ' + frame +
        '. Scan again and confirm the item to check its current position.',
      ...(sighting.source === 'camera' ? { itemName: sighting.itemName } : {}),
    };
  }
  if (!quotesTrackLoss) return undefined;
  const position = quotedSide ? 'near the ' + quotedSide + ' of the previous camera image' : 'in the previous camera image';
  return { text: 'The camera message refers to the item last tracked ' + position +
    '. I cannot check that image here, so open Find item, scan again, and confirm the match.' };
}

export function isWalkingSafetyQuestion(input: string): boolean {
  const safeTravel = /\b(?:safe|safely)\b/i.test(input) &&
    /\b(?:path|route|walk|walking|navigate|take(?: \w+){0,3} steps)\b/i.test(input);
  return safeTravel || /\bclear (?:walking route|route to|walking path|path to|to walk)\b/i.test(input) ||
    /\bguide me around\b[^.?!]*\bobstacles?\b/i.test(input);
}

function savedItemLookup(question: string): { name: string; type: 'location' | 'photo' | 'find' } | undefined {
  const phrase = question.replace(/[.?!]+$/, '').replace(/\s+/g, ' ');
  const photo = phrase.match(/^is there a saved photo (?:of|for) (.+)$/)?.[1];
  if (photo) return { name: requestedItemName(photo), type: 'photo' };
  const location =
    phrase.match(/^where(?: in .+?)? did i (?:last )?save (.+)$/)?.[1] ??
    phrase.match(/^(?:what|which) (?:room|place|location) (?:did i (?:last )?save|is (?:saved|stored)) for (.+)$/)?.[1] ??
    phrase.match(/^do you have a (?:saved )?location for (.+)$/)?.[1] ??
    phrase.match(/^i moved (.+?) to .+?[.!]\s+(?:what place is still saved|which room is still in its record)$/)?.[1] ??
    phrase.match(/^(.+?) (?:is|are) not (?:on|in|at) .+?[.!]\s+what place do you have saved$/)?.[1];
  if (location) return { name: requestedItemName(location), type: 'location' };
  const find = phrase.match(/^(?:where (?:is|are)|where['’]s|(?:please )?(?:find|locate|look for)) (.+)$/)?.[1];
  if (find) return { name: requestedItemName(find), type: 'find' };
  return undefined;
}

function missingSavedLocation(child: boolean, older: boolean): AssistantReply {
  return { text: child
    ? 'I do not have a saved place for that item. Tap Find item to look with the camera. Ask an adult to help if you need to move around.'
    : older ? 'I do not have a saved place for that item. Tap Find item to check with the camera, then confirm any possible match yourself.'
      : 'I do not have a saved location for that item. You can open Find item and try the camera. The camera recognizes general object categories, so please confirm any match yourself.' };
}

function asksForCurrentView(question: string): boolean {
  return /^(?:can|could) you see (?!where\b|what\b|which\b)/.test(question) ||
    /^(?:can|could) you tell (?:if|whether) [^.!?]*\b(?:visible|in front of me)\b/.test(question) ||
    /^(?:is|are) [^.!?]+ still (?:on|at|in|near)\b/.test(question) ||
    /(?:^|[.!?]\s+)did you see (?:it|them|that) there\b/.test(question);
}

export function answerOffline(input: string, context: AssistantContext, style: OfflineStyle = {}): AssistantReply {
  const question = input.toLowerCase().trim();
  const clean = requestedItemName(input);
  const child = style.ageBand === 'child';
  const older = style.ageBand === 'older';
  const teen = style.ageBand === 'teen';
  const stale = style.vocabulary === 'technical'
    ? 'This is a saved record, not a verified current observation.'
    : style.vocabulary === 'everyday' || child
      ? 'This note may be old. I cannot see the item now.'
      : 'This is a saved memory, not a current sighting.';
  if (!question) return { text: child ? 'Tell me the name of the item you want to find.' :
    'Tell me what you want to find, or ask about a saved room.' };
  if (isWalkingSafetyQuestion(question)) {
    return { text: child
      ? 'I cannot tell whether it is safe to walk there. Ask a trusted adult to help you check.'
      : 'I cannot verify whether a walking route is safe. A saved room scan only describes the room at the time it was captured.' };
  }
  const cameraReply = answerCameraTrackingQuestion(input);
  if (cameraReply) return cameraReply;
  const currentView = asksForCurrentView(question);
  const lookup = savedItemLookup(question);
  if (!currentView && !lookup && /\b(help|what can you do|how do i use)\b/.test(question)) {
    return { text: child ? 'Ask where an item was saved, or tap Find item to look with the camera. You can say, “Where is my cup?”' :
      older ? 'Ask where an item was last saved. To check a room, tap Rooms. To look now, tap Find item and use the camera.' :
        teen ? 'Ask about a saved item or room, or tap Find item to use the camera.' :
          'You can ask where a saved item was last seen, ask about a room, or open the camera to search. Say, for example, “Where is my Stanley Cup?”' };
  }
  let savedItem: MemoryItem | undefined;
  if (lookup?.name) {
    const resolved = resolveSavedItemMatches(context.items, lookup.name);
    const matches = resolved.matches.length || resolved.ambiguous || lookup.type === 'find'
      ? resolved.matches
      : context.items.filter((entry) => requestedItemName(entry.name).endsWith(` ${lookup.name}`));
    if (resolved.ambiguous || matches.length > 1) {
      return { text: 'More than one saved item could match. Which one do you mean?', kind: 'saved-record' };
    }
    savedItem = matches[0];
    if (lookup.type === 'photo') {
      return { text: savedItem
        ? `There is ${savedItem.imageUri ? 'a' : 'no'} saved photo for ${savedItem.name}.`
        : 'I do not have a saved photo for that item.', kind: 'saved-record' };
    }
    if (lookup.type === 'location' && !savedItem) return { ...missingSavedLocation(child, older), kind: 'saved-record' };
  }
  const item = savedItem ?? context.items.find((entry) => {
    const name = requestedItemName(entry.name);
    return name && (clean === name || question.includes(name));
  });
  if (item) {
    const room = context.rooms.find((entry) => entry.id === item.roomId);
    const place = [room?.name, item.likelyZone].filter(Boolean).join(', ');
    if (currentView) {
      const saved = place ? `${item.name} was last saved in ${place}. ` : '';
      return { text: `${saved}I cannot verify where it is now without a fresh camera scan. Tap Scan for item to check.`,
        itemName: item.name, roomId: room?.id, kind: 'current-view' };
    }
    const notes = item.notes && !item.notes.startsWith('Saved from') ? item.notes + ' ' : '';
    const next = child ? 'Tap Scan for item to look now.' :
      older ? 'If you want to check now, tap Scan for item.' : 'Would you like to scan for it?';
    return {
      text: `${item.name} was last saved${place ? ` in ${place}` : ''}. ${notes}${stale} ${next}`,
      itemName: item.name,
      roomId: room?.id,
      ...(savedItem ? { kind: 'saved-record' as const } : {}),
    };
  }
  if (currentView) {
    return { text: 'I cannot verify what is visible without a fresh camera scan. Open Find item to check.',
      kind: 'current-view' };
  }
  const room = context.rooms.find((entry) => question.includes(entry.name.toLowerCase()));
  if (room) {
    const count = context.scans.filter((scan) => scan.roomId === room.id).length;
    const records = `${count} saved ${count === 1 ? 'scan' : 'scans'} and ${room.itemCount} saved ${room.itemCount === 1 ? 'item' : 'items'}`;
    return { text: child
      ? `${room.name} has ${records}. Tap Open saved room to see them. These notes may be old.`
      : older ? `${room.name}: ${room.description || 'no room notes yet'}. There are ${records}. Tap Open saved room to review them. These records may be out of date.`
        : `${room.name}: ${room.description || 'no room notes yet'}. ${records}. Open the room to review them. These records may be out of date.`, roomId: room.id };
  }
  if (/\b(room|rooms|map|scans)\b/.test(question)) {
    if (!context.rooms.length) return { text: child
      ? 'No rooms are saved yet. Tap Rooms, add a room, and take a photo.'
      : 'No rooms are saved yet. Open Rooms, add a room, then capture a photo or guided AR scan.' };
    return { text: `You have ${context.rooms.length} saved ${context.rooms.length === 1 ? 'room' : 'rooms'}: ${context.rooms.map((entry) => entry.name).join(', ')}. ${child || older ? 'Tap Rooms to see the saved scans and photos.' : 'Open Rooms to review the maps and photos.'}` };
  }
  if (/\b(find|where|looking for|locate|search)\b/.test(question)) {
    return missingSavedLocation(child, older);
  }
  if (style.modelAvailable) {
    return { text: 'I can help with saved items and rooms. Open Find item if you need to check with the camera.' };
  }
  return { text: child
    ? 'I can help with saved items and rooms. Ask where an item was saved, or tap Find item to look with the camera.'
    : older ? 'I can review saved items and rooms while offline. Ask where an item was last saved, or tap Find item to check with the camera. For longer conversations, download a local model in Settings.'
      : teen ? 'I can use saved items and rooms offline. Ask about one, or tap Find item to scan. For open questions, download a local model in Settings.'
        : 'I can use saved items and rooms while offline. Ask where an item was last saved, ask about a room, or choose Find item for a camera scan. For more open-ended questions, download a local model in Settings.' };
}
