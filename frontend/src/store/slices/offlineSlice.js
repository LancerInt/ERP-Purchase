/**
 * Offline / sync state shown by the OfflineBar and the outbox badge.
 *
 *   online      — false when the browser reports offline OR the API could not
 *                 be reached (reason 'browser' | 'server'); true again on the
 *                 first successful response.
 *   cacheAsOf   — savedAt of the most recent GET answered from the read cache,
 *                 so the bar can say "showing data saved at 10:32".
 *   pending     — outbox rows waiting/sending; failed — rows needing review.
 *   syncing     — a replay is in progress; lastSyncAt — last replay that landed.
 */
import { createSlice } from '@reduxjs/toolkit';

const initialState = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  reason: null,
  lastOnlineAt: null,
  cacheAsOf: null,
  pending: 0,
  failed: 0,
  conflicts: 0,
  syncing: false,
  lastSyncAt: null,
  lastSyncError: null,
};

const offlineSlice = createSlice({
  name: 'offline',
  initialState,
  reducers: {
    setOnline(state, action) {
      const { online, reason = null, at = Date.now() } = action.payload || {};
      state.online = !!online;
      state.reason = online ? null : reason;
      if (online) {
        state.lastOnlineAt = at;
        state.cacheAsOf = null;
      }
    },
    cacheServed(state, action) {
      const at = action.payload;
      // Keep the most recent snapshot time so the bar reads sensibly.
      if (at && (!state.cacheAsOf || at > state.cacheAsOf)) state.cacheAsOf = at;
    },
    setOutboxCounts(state, action) {
      const { pending = 0, failed = 0, conflicts = 0 } = action.payload || {};
      state.pending = pending;
      state.failed = failed;
      state.conflicts = conflicts;
    },
    setSyncing(state, action) {
      state.syncing = !!action.payload;
    },
    syncFinished(state, action) {
      state.syncing = false;
      const { at = Date.now(), error = null } = action.payload || {};
      if (!error) state.lastSyncAt = at;
      state.lastSyncError = error;
    },
  },
});

export const { setOnline, cacheServed, setOutboxCounts, setSyncing, syncFinished } = offlineSlice.actions;
export default offlineSlice.reducer;
