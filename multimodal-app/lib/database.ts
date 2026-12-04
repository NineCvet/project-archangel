import * as SQLite from 'expo-sqlite';

import { deleteAllCapturedImages, deleteCapturedImage } from './fileStorage';
import type { AppSummary, MemoryItem, Room, RoomScan, UserProfile } from './types';
import type { LocalModelId, VisualModelId } from './localLlm';
import { experimentVariant, isExperimentBuild } from './buildVariant';
import { isPhotoRegion, type PhotoRegion } from './photoMatch';

const DATABASE_NAME = 'archangel.db';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let initializationPromise: Promise<void> | null = null;

function now() {
  return new Date().toISOString();
}

function id(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function getDb() {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync(DATABASE_NAME).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }

  const db = await dbPromise;
  await db.execAsync('PRAGMA foreign_keys = ON;');
  return db;
}

async function migrate() {
  const db = await getDb();

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      last_scanned_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES user_profiles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS memory_items (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      room_id TEXT,
      name TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      likely_zone TEXT NOT NULL DEFAULT '',
      image_uri TEXT,
      lookup_count INTEGER NOT NULL DEFAULT 0,
      last_looked_for_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES user_profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS memory_item_photo_marks (
      item_id TEXT PRIMARY KEY NOT NULL,
      image_uri TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      CHECK (x >= 0 AND y >= 0 AND width > 0 AND height > 0 AND x + width <= 1 AND y + height <= 1),
      FOREIGN KEY (item_id) REFERENCES memory_items(id) ON DELETE CASCADE
    );

    CREATE TRIGGER IF NOT EXISTS discard_replaced_photo_mark
    AFTER UPDATE OF image_uri ON memory_items
    WHEN OLD.image_uri IS NOT NEW.image_uri
    BEGIN
      DELETE FROM memory_item_photo_marks WHERE item_id = NEW.id;
    END;

    CREATE TABLE IF NOT EXISTS room_scans (
      id TEXT PRIMARY KEY NOT NULL,
      room_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      preview_uri TEXT,
      layout_json TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES user_profiles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_preferences (
      user_id TEXT PRIMARY KEY NOT NULL,
      age_band TEXT NOT NULL DEFAULT 'adult',
      detail TEXT NOT NULL DEFAULT 'balanced',
      vocabulary TEXT NOT NULL DEFAULT 'standard',
      speaking_rate REAL NOT NULL DEFAULT 0.86,
      FOREIGN KEY (user_id) REFERENCES user_profiles(id) ON DELETE CASCADE
    );
  `);
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(profile_preferences)');
  const names = new Set(columns.map((column) => column.name));
  if (!names.has('vocabulary')) await db.execAsync("ALTER TABLE profile_preferences ADD COLUMN vocabulary TEXT NOT NULL DEFAULT 'standard'");
  if (!names.has('speaking_rate')) {
    await db.execAsync('ALTER TABLE profile_preferences ADD COLUMN speaking_rate REAL NOT NULL DEFAULT 0.86');
    await db.execAsync("UPDATE profile_preferences SET speaking_rate = COALESCE((SELECT CAST(value AS REAL) FROM app_settings WHERE key = 'speech_rate'), 0.86)");
  }
}

async function seedIfEmpty() {
  const db = await getDb();
  const count = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM user_profiles');

  if ((count?.count ?? 0) > 0) {
    return;
  }

  const createdAt = now();
  const userId = 'user_default';

  await db.runAsync('INSERT INTO user_profiles (id, name, created_at, active) VALUES (?, ?, ?, ?)', [
    userId,
    'Default profile',
    createdAt,
    1,
  ]);
}

export async function initializeAppData() {
  if (!initializationPromise) {
    initializationPromise = (async () => {
      await migrate();
      await seedIfEmpty();
    })().catch((error) => {
      initializationPromise = null;
      throw error;
    });
  }
  return initializationPromise;
}

export async function clearAllSavedData() {
  const db = await getDb();
  await deleteAllCapturedImages();
  await db.runAsync('DELETE FROM user_profiles');
  await db.runAsync('DELETE FROM app_settings');
  await seedIfEmpty();
}

export type OnlineModelId = 'gpt-6-luna' | 'gpt-6.1-terra' | 'gpt-6.1-sol' | 'ollama';
export type AssistantSettings = { mode: 'offline' | 'online'; serverUrl: string; accessCode: string; model: OnlineModelId };
export type AgeBand = 'child' | 'teen' | 'adult' | 'older';
export type ExplanationDetail = 'simple' | 'balanced' | 'detailed';
export type VocabularyLevel = 'everyday' | 'standard' | 'technical';
export type ProfilePreferences = { ageBand: AgeBand; detail: ExplanationDetail;
  vocabulary: VocabularyLevel; speakingRate: number };

const conversationIds: LocalModelId[] = ['qwen3', 'qwen17', 'smollm17', 'smol256', 'smol500', 'qwen35_08', 'qwen35_2b'];
const cameraIds: VisualModelId[] = ['detector', 'smol256', 'smol500', 'qwen35_08', 'qwen35_2b'];

export async function getModelSelections(): Promise<{ conversation: LocalModelId; camera: VisualModelId }> {
  await initializeAppData();
  const db = await getDb();
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key IN ('conversation_model', 'camera_model')"
  );
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  if (isExperimentBuild) return {
    conversation: experimentVariant.conversationModel as LocalModelId,
    camera: experimentVariant.cameraModel as VisualModelId,
  };
  const conversation = conversationIds.find((candidate) => candidate === values.conversation_model) ?? 'qwen3';
  const camera = cameraIds.find((candidate) => candidate === values.camera_model) ?? 'detector';
  return { conversation, camera };
}

export async function setModelSelections(selection: { conversation: LocalModelId; camera: VisualModelId }): Promise<void> {
  if (isExperimentBuild) throw new Error('This experiment uses fixed models. Open the main Archangel app to choose models.');
  await initializeAppData();
  const db = await getDb();
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('conversation_model', ?)", [selection.conversation]);
    await transaction.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('camera_model', ?)", [selection.camera]);
  });
}

export async function getAssistantSettings(): Promise<AssistantSettings> {
  await initializeAppData();
  const db = await getDb();
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key IN ('assistant_mode', 'assistant_url', 'assistant_code', 'assistant_model')"
  );
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const model: OnlineModelId = values.assistant_model === 'gpt-6.1-terra' || values.assistant_model === 'gpt-6.1-sol' ||
    values.assistant_model === 'ollama' ? values.assistant_model : 'gpt-6-luna';
  return { mode: values.assistant_mode === 'online' ? 'online' : 'offline',
    serverUrl: values.assistant_url || '', accessCode: values.assistant_code || '', model };
}

export async function setAssistantSettings(settings: AssistantSettings) {
  await initializeAppData();
  const db = await getDb();
  const values = [
    ['assistant_mode', settings.mode],
    ['assistant_url', settings.serverUrl.trim().replace(/\/$/, '')],
    ['assistant_code', settings.accessCode.trim()],
    ['assistant_model', settings.model],
  ];
  await db.withExclusiveTransactionAsync(async (transaction) => {
    for (const [key, value] of values) {
      await transaction.runAsync('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
    }
  });
}

export type SpeechSettings = { voice: string; rate: number };
export type SpeechEngineSettings = { input: 'android' | 'whisper' | 'online'; output: 'android' | 'sherpa' };

export async function getSpeechEngineSettings(): Promise<SpeechEngineSettings> {
  await initializeAppData();
  const db = await getDb();
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key IN ('speech_input_engine', 'speech_output_engine')"
  );
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return { input: values.speech_input_engine === 'whisper' || values.speech_input_engine === 'online'
      ? values.speech_input_engine : 'android',
    output: values.speech_output_engine === 'sherpa' ? 'sherpa' : 'android' };
}

export async function setSpeechEngineSettings(settings: SpeechEngineSettings): Promise<void> {
  await initializeAppData();
  const db = await getDb();
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('speech_input_engine', ?)", [settings.input]);
    await transaction.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('speech_output_engine', ?)", [settings.output]);
  });
}

export async function getSpeechSettings(): Promise<SpeechSettings> {
  await initializeAppData();
  const db = await getDb();
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key = 'speech_voice'"
  );
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const profile = await getProfilePreferences();
  return { voice: values.speech_voice || '', rate: profile.speakingRate };
}

export async function setSpeechSettings(settings: SpeechSettings) {
  const user = await getActiveUser();
  if (!Number.isFinite(settings.rate) || settings.rate < 0.6 || settings.rate > 1.2)
    throw new Error('Choose a valid speaking speed.');
  const db = await getDb();
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('speech_voice', ?)", [settings.voice]);
    await transaction.runAsync(`INSERT INTO profile_preferences (user_id, age_band, detail, vocabulary, speaking_rate)
      VALUES (?, 'adult', 'balanced', 'standard', ?)
      ON CONFLICT(user_id) DO UPDATE SET speaking_rate = excluded.speaking_rate`, [user.id, settings.rate]);
  });
}

export async function getActiveUser(): Promise<UserProfile> {
  await initializeAppData();
  const db = await getDb();
  const row = await db.getFirstAsync<{
    id: string;
    name: string;
    created_at: string;
    active: number;
  }>('SELECT id, name, created_at, active FROM user_profiles WHERE active = 1 LIMIT 1');

  if (!row) {
    throw new Error('No active user profile found.');
  }

  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    active: row.active === 1,
  };
}

export async function listUserProfiles(): Promise<UserProfile[]> {
  await initializeAppData();
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: string; name: string; created_at: string; active: number }>(
    'SELECT id, name, created_at, active FROM user_profiles ORDER BY active DESC, created_at ASC'
  );
  return rows.map((row) => ({ id: row.id, name: row.name, createdAt: row.created_at, active: row.active === 1 }));
}

export async function createUserProfile(name: string, preferences: ProfilePreferences): Promise<UserProfile> {
  await initializeAppData();
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40) throw new Error('Enter a profile name up to 40 characters.');
  const db = await getDb();
  const userId = id('user');
  const createdAt = now();
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync('UPDATE user_profiles SET active = 0');
    await transaction.runAsync('INSERT INTO user_profiles (id, name, created_at, active) VALUES (?, ?, ?, 1)',
      [userId, trimmed, createdAt]);
    await transaction.runAsync(`INSERT INTO profile_preferences (user_id, age_band, detail, vocabulary, speaking_rate)
      VALUES (?, ?, ?, ?, ?)`, [userId, preferences.ageBand, preferences.detail,
      preferences.vocabulary, preferences.speakingRate]);
  });
  return { id: userId, name: trimmed, createdAt, active: true };
}

export async function setActiveUserProfile(userId: string): Promise<void> {
  await initializeAppData();
  const db = await getDb();
  const row = await db.getFirstAsync<{ id: string }>('SELECT id FROM user_profiles WHERE id = ?', [userId]);
  if (!row) throw new Error('This profile no longer exists.');
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync('UPDATE user_profiles SET active = 0');
    await transaction.runAsync('UPDATE user_profiles SET active = 1 WHERE id = ?', [userId]);
  });
}

export async function getProfilePreferences(): Promise<ProfilePreferences> {
  const user = await getActiveUser();
  const db = await getDb();
  const row = await db.getFirstAsync<{ age_band: string; detail: string; vocabulary: string; speaking_rate: number }>(
    'SELECT age_band, detail, vocabulary, speaking_rate FROM profile_preferences WHERE user_id = ?', [user.id]);
  const ageBand: AgeBand = row?.age_band === 'child' || row?.age_band === 'teen' || row?.age_band === 'older'
    ? row.age_band : 'adult';
  const detail: ExplanationDetail = row?.detail === 'simple' || row?.detail === 'detailed'
    ? row.detail : 'balanced';
  const vocabulary: VocabularyLevel = row?.vocabulary === 'everyday' || row?.vocabulary === 'technical'
    ? row.vocabulary : 'standard';
  const rate = Number(row?.speaking_rate);
  return { ageBand, detail, vocabulary,
    speakingRate: Number.isFinite(rate) && rate >= 0.6 && rate <= 1.2 ? rate : 0.86 };
}

export async function setProfilePreferences(preferences: ProfilePreferences): Promise<void> {
  const user = await getActiveUser();
  if (!(['child', 'teen', 'adult', 'older'] as string[]).includes(preferences.ageBand) ||
      !(['simple', 'balanced', 'detailed'] as string[]).includes(preferences.detail) ||
      !(['everyday', 'standard', 'technical'] as string[]).includes(preferences.vocabulary) ||
      !Number.isFinite(preferences.speakingRate) || preferences.speakingRate < 0.6 || preferences.speakingRate > 1.2) {
    throw new Error('Choose a valid age range and explanation style.');
  }
  const db = await getDb();
  await db.runAsync(`INSERT OR REPLACE INTO profile_preferences
    (user_id, age_band, detail, vocabulary, speaking_rate) VALUES (?, ?, ?, ?, ?)`,
    [user.id, preferences.ageBand, preferences.detail, preferences.vocabulary, preferences.speakingRate]);
}

function mapRoom(row: {
  id: string;
  user_id: string;
  name: string;
  description: string;
  last_scanned_at: string | null;
  item_count: number;
}): Room {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description,
    lastScannedAt: row.last_scanned_at,
    itemCount: row.item_count,
  };
}

function mapMemoryItem(row: {
  id: string;
  user_id: string;
  room_id: string | null;
  name: string;
  notes: string;
  likely_zone: string;
  image_uri: string | null;
  lookup_count: number;
  last_looked_for_at: string | null;
  created_at: string;
}): MemoryItem {
  return {
    id: row.id,
    userId: row.user_id,
    roomId: row.room_id,
    name: row.name,
    notes: row.notes,
    likelyZone: row.likely_zone,
    imageUri: row.image_uri,
    lookupCount: row.lookup_count,
    lastLookedForAt: row.last_looked_for_at,
    createdAt: row.created_at,
  };
}

function mapRoomScan(row: {
  id: string;
  room_id: string;
  user_id: string;
  mode: 'photo' | 'ar';
  status: 'saved' | 'fallback';
  preview_uri: string | null;
  layout_json: string;
  notes: string;
  created_at: string;
}): RoomScan {
  return {
    id: row.id,
    roomId: row.room_id,
    userId: row.user_id,
    mode: row.mode,
    status: row.status,
    previewUri: row.preview_uri,
    layoutJson: row.layout_json,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

export async function getRooms(): Promise<Room[]> {
  const user = await getActiveUser();
  const db = await getDb();
  const rows = await db.getAllAsync<Parameters<typeof mapRoom>[0]>(
    `SELECT rooms.id, rooms.user_id, rooms.name, rooms.description, rooms.last_scanned_at,
      COUNT(memory_items.id) AS item_count
     FROM rooms
     LEFT JOIN memory_items ON memory_items.room_id = rooms.id
     WHERE rooms.user_id = ?
     GROUP BY rooms.id
     ORDER BY rooms.name COLLATE NOCASE ASC`,
    [user.id]
  );
  return rows.map(mapRoom);
}

export async function getMemoryItems(limit?: number): Promise<MemoryItem[]> {
  const user = await getActiveUser();
  const db = await getDb();
  const rows = await db.getAllAsync<Parameters<typeof mapMemoryItem>[0]>(
    `SELECT id, user_id, room_id, name, notes, likely_zone, image_uri, lookup_count, last_looked_for_at, created_at
     FROM memory_items
     WHERE user_id = ?
     ORDER BY lookup_count DESC, name COLLATE NOCASE ASC
     ${limit ? 'LIMIT ?' : ''}`,
    limit ? [user.id, limit] : [user.id]
  );
  return rows.map(mapMemoryItem);
}

export async function getMemoryItemPhotoMark(itemId: string, imageUri: string): Promise<PhotoRegion | null> {
  if (!itemId.trim() || !imageUri.trim()) return null;
  await initializeAppData();
  const db = await getDb();
  const region = await db.getFirstAsync<PhotoRegion>(
    `SELECT marks.x, marks.y, marks.width, marks.height
     FROM memory_item_photo_marks marks
     JOIN memory_items item ON item.id = marks.item_id AND item.image_uri = marks.image_uri
     JOIN user_profiles profile ON profile.id = item.user_id AND profile.active = 1
     WHERE marks.item_id = ? AND marks.image_uri = ?`, [itemId, imageUri]);
  return isPhotoRegion(region) ? region : null;
}

export async function saveMemoryItemPhotoMark(itemId: string, imageUri: string, region: PhotoRegion): Promise<void> {
  if (!itemId.trim() || !imageUri.trim() || !isPhotoRegion(region)) {
    throw new Error('Select a valid identifying mark on the saved photo.');
  }
  await initializeAppData();
  const db = await getDb();
  const { x, y, width, height } = region;
  const result = await db.runAsync(
    `INSERT INTO memory_item_photo_marks (item_id, image_uri, x, y, width, height)
     SELECT item.id, item.image_uri, ?, ?, ?, ?
     FROM memory_items item
     JOIN user_profiles profile ON profile.id = item.user_id AND profile.active = 1
     WHERE item.id = ? AND item.image_uri = ?
     ON CONFLICT(item_id) DO UPDATE SET image_uri = excluded.image_uri,
       x = excluded.x, y = excluded.y, width = excluded.width, height = excluded.height`,
    [x, y, width, height, itemId, imageUri]);
  if (!result.changes) throw new Error('The saved photo has changed. Reopen the camera to select its mark.');
}

export async function getRecentItems(limit = 4): Promise<MemoryItem[]> {
  const user = await getActiveUser();
  const db = await getDb();
  const rows = await db.getAllAsync<Parameters<typeof mapMemoryItem>[0]>(
    `SELECT id, user_id, room_id, name, notes, likely_zone, image_uri, lookup_count, last_looked_for_at, created_at
     FROM memory_items
     WHERE user_id = ?
     ORDER BY COALESCE(last_looked_for_at, created_at) DESC
     LIMIT ?`,
    [user.id, limit]
  );
  return rows.map(mapMemoryItem);
}

export async function getRoomScans(limit?: number): Promise<RoomScan[]> {
  const user = await getActiveUser();
  const db = await getDb();
  const rows = await db.getAllAsync<Parameters<typeof mapRoomScan>[0]>(
    `SELECT id, room_id, user_id, mode, status, preview_uri, layout_json, notes, created_at
     FROM room_scans
     WHERE user_id = ?
     ORDER BY created_at DESC
     ${limit ? 'LIMIT ?' : ''}`,
    limit ? [user.id, limit] : [user.id]
  );
  return rows.map(mapRoomScan);
}

export async function getRoomScanById(scanId: string): Promise<RoomScan | null> {
  const user = await getActiveUser();
  const db = await getDb();
  const row = await db.getFirstAsync<Parameters<typeof mapRoomScan>[0]>(
    `SELECT id, room_id, user_id, mode, status, preview_uri, layout_json, notes, created_at
     FROM room_scans WHERE id = ? AND user_id = ?`, [scanId, user.id]
  );
  return row ? mapRoomScan(row) : null;
}

export async function getSummary(): Promise<AppSummary> {
  const [activeUser, rooms, frequentItems, recentItems, roomScans] = await Promise.all([
    getActiveUser(),
    getRooms(),
    getMemoryItems(5),
    getRecentItems(4),
    getRoomScans(5),
  ]);

  return {
    activeUser,
    rooms,
    frequentItems,
    recentItems,
    roomScans,
  };
}

export async function markItemLookedFor(itemId: string) {
  const db = await getDb();
  await db.runAsync(
    'UPDATE memory_items SET lookup_count = lookup_count + 1, last_looked_for_at = ? WHERE id = ?',
    [now(), itemId]
  );
}

export async function addMemoryItem(input: {
  name: string;
  roomId: string | null;
  likelyZone: string;
  notes: string;
  imageUri?: string | null;
}) {
  const user = await getActiveUser();
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO memory_items
      (id, user_id, room_id, name, notes, likely_zone, image_uri, lookup_count, last_looked_for_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id('item'),
      user.id,
      input.roomId,
      input.name.trim(),
      input.notes.trim(),
      input.likelyZone.trim(),
      input.imageUri ?? null,
      1,
      now(),
      now(),
    ]
  );
}

export async function saveFoundLocationHint(name: string, hint: string) {
  const user = await getActiveUser();
  const db = await getDb();
  const existing = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM memory_items WHERE user_id = ? AND name = ? COLLATE NOCASE
     ORDER BY created_at DESC LIMIT 1`,
    [user.id, name.trim()]
  );
  if (existing) {
    await db.runAsync('UPDATE memory_items SET likely_zone = ? WHERE id = ? AND user_id = ?',
      [hint.trim(), existing.id, user.id]);
  } else {
    await addMemoryItem({
      name,
      roomId: null,
      likelyZone: hint,
      notes: 'Saved after confirming a camera detection.',
    });
  }
}

export async function deleteMemoryItem(itemId: string) {
  const user = await getActiveUser();
  const db = await getDb();
  const item = await db.getFirstAsync<{ image_uri: string | null }>(
    'SELECT image_uri FROM memory_items WHERE id = ? AND user_id = ?', [itemId, user.id]
  );
  if (!item) return;
  await deleteCapturedImage(item.image_uri);
  await db.runAsync('DELETE FROM memory_items WHERE id = ? AND user_id = ?', [itemId, user.id]);
}

export async function addRoom(input: { name: string; description: string }) {
  const user = await getActiveUser();
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO rooms (id, user_id, name, description, last_scanned_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id('room'), user.id, input.name.trim(), input.description.trim(), null, now()]
  );
}

export async function saveRoomScan(input: {
  roomId: string;
  mode: 'photo' | 'ar';
  status: 'saved' | 'fallback';
  previewUri: string | null;
  layoutJson: string;
  notes: string;
}) {
  const user = await getActiveUser();
  const db = await getDb();
  const createdAt = now();
  await db.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync(
      `INSERT INTO room_scans
        (id, room_id, user_id, mode, status, preview_uri, layout_json, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id('scan'),
        input.roomId,
        user.id,
        input.mode,
        input.status,
        input.previewUri,
        input.layoutJson,
        input.notes.trim(),
        createdAt,
      ]
    );
    await transaction.runAsync('UPDATE rooms SET last_scanned_at = ? WHERE id = ?',
      [createdAt, input.roomId]);
  });
}
