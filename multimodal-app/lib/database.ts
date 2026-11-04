import * as SQLite from 'expo-sqlite';

import type { AppSummary, MemoryItem, Room, RoomScan, UserProfile } from './types';

const DATABASE_NAME = 'archangel.db';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function now() {
  return new Date().toISOString();
}

function id(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function getDb() {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync(DATABASE_NAME);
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
  `);
}

async function seedIfEmpty() {
  const db = await getDb();
  const count = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM user_profiles');

  if ((count?.count ?? 0) > 0) {
    return;
  }

  const createdAt = now();
  const userId = 'user_default';
  const bedroomId = 'room_bedroom';
  const entryId = 'room_entry';

  await db.runAsync('INSERT INTO user_profiles (id, name, created_at, active) VALUES (?, ?, ?, ?)', [
    userId,
    'Default profile',
    createdAt,
    1,
  ]);
  await db.runAsync(
    'INSERT INTO rooms (id, user_id, name, description, last_scanned_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [bedroomId, userId, 'Bedroom', 'Bed, desk, wardrobe, and charging area.', null, createdAt]
  );
  await db.runAsync(
    'INSERT INTO rooms (id, user_id, name, description, last_scanned_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [entryId, userId, 'Entryway', 'Door, shoe rack, hooks, and bag drop zone.', null, createdAt]
  );
  await db.runAsync(
    `INSERT INTO memory_items
      (id, user_id, room_id, name, notes, likely_zone, image_uri, lookup_count, last_looked_for_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'item_backpack',
      userId,
      entryId,
      'Backpack',
      'Usually placed near the door after school.',
      'Door-side hook or floor by shoe rack',
      null,
      4,
      createdAt,
      createdAt,
    ]
  );
  await db.runAsync(
    `INSERT INTO memory_items
      (id, user_id, room_id, name, notes, likely_zone, image_uri, lookup_count, last_looked_for_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'item_headphones',
      userId,
      bedroomId,
      'Headphones',
      'Often left near the charger.',
      'Desk or nightstand',
      null,
      2,
      createdAt,
      createdAt,
    ]
  );
}

export async function initializeAppData() {
  await migrate();
  await seedIfEmpty();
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

export async function getRoomScans(limit = 6): Promise<RoomScan[]> {
  const user = await getActiveUser();
  const db = await getDb();
  const rows = await db.getAllAsync<Parameters<typeof mapRoomScan>[0]>(
    `SELECT id, room_id, user_id, mode, status, preview_uri, layout_json, notes, created_at
     FROM room_scans
     WHERE user_id = ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [user.id, limit]
  );
  return rows.map(mapRoomScan);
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
  await db.runAsync(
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
  await db.runAsync('UPDATE rooms SET last_scanned_at = ? WHERE id = ?', [createdAt, input.roomId]);
}
