export type UserProfile = {
  id: string;
  name: string;
  createdAt: string;
  active: boolean;
};

export type Room = {
  id: string;
  userId: string;
  name: string;
  description: string;
  lastScannedAt: string | null;
  itemCount: number;
};

export type RoomScan = {
  id: string;
  roomId: string;
  userId: string;
  mode: 'photo' | 'ar';
  status: 'saved' | 'fallback';
  previewUri: string | null;
  layoutJson: string;
  notes: string;
  createdAt: string;
};

export type MemoryItem = {
  id: string;
  userId: string;
  roomId: string | null;
  name: string;
  notes: string;
  likelyZone: string;
  imageUri: string | null;
  lookupCount: number;
  lastLookedForAt: string | null;
  createdAt: string;
};

export type AppSummary = {
  activeUser: UserProfile;
  rooms: Room[];
  frequentItems: MemoryItem[];
  recentItems: MemoryItem[];
  roomScans: RoomScan[];
};

export type RoomScanCapabilities = {
  platform: string;
  arAvailable: boolean;
  depthAvailable: boolean;
  reason: string;
};
