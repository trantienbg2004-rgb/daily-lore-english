# SAGA-004 — BUG-005 Design Spec: Multi-Device Cloud Tombstones

**Status:** DESIGN ONLY (NOT IMPLEMENTED in SAGA-004).  
**Decision Gate Result:** Current Firestore Security Rules (`saga-english`) deny any subcollection outside `/users/{uid}/senses/{senseId}` and `/users/{uid}/meta/{docId}`, and legacy clients (`<= 3a6f00ff`) do not read or respect cloud tombstones and would strip soft-delete flags or re-upload deleted senses. Per SAGA-004 Architecture Decision Gate, BUG-005 is deferred to a two-phase rollout after BUG-003.

---

## 1. Proposed Firestore Schema

Add a dedicated subcollection per UID:
- **Path:** `/users/{uid}/tombstones/{senseId}` (using `sanitizeSenseDocId(senseId)`)
- **Fields:**
  - `id`: `string` (`<= 150` chars, original `senseId`)
  - `deletedAt`: `number` (epoch ms, client/server timestamp)
  - `generation`: `number` (monotonic integer >= 1)
  - `clientSchema`: `number` (`>= 2`)
- **Sense Document Extension (`/users/{uid}/senses/{senseId}`):**
  - `generation`: `number` (monotonic integer >= 1; incremented on intentional re-add)

---

## 2. Re-add Generation & Stale Replay Rules

To prevent device clock skew or stale offline replay from resurrecting deleted words or overriding intentional re-adds:

1. **Normal Update:** Keeps current `generation` (e.g., `g = 1`), increments `syncRev`.
2. **Delete Intent:** Writes `/users/{uid}/tombstones/{senseId}` with `generation = currentGen` and deletes `/users/{uid}/senses/{senseId}`.
3. **Intentional Re-add:** Client reads highest known `generation` (`max(localGen, tombstoneGen)`), sets `sense.generation = maxGen + 1`, and writes `/users/{uid}/senses/{senseId}` (optionally deleting or superseding the tombstone with lower `generation`).
4. **Conflict Resolution:**
   - If `tombstone.generation >= sense.generation` → **Tombstone wins** (sense remains deleted; stale replay from an offline device with `sense.generation <= tombstone.generation` cannot increment `generation` and is discarded).
   - If `sense.generation > tombstone.generation` → **Intentional re-add wins**.

---

## 3. Firestore Security Rules Draft (Do Not Auto-Deploy)

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid} {
      allow read, delete: if request.auth != null && request.auth.uid == uid;
      allow create, update: if request.auth != null
        && request.auth.uid == uid
        && request.resource.data.keys().size() <= 20;

      match /senses/{senseId} {
        allow read: if request.auth != null && request.auth.uid == uid;
        allow create, update: if request.auth != null
          && request.auth.uid == uid
          && senseId.size() <= 160
          && request.resource.data.keys().size() <= 25
          && request.resource.data.word is string
          && request.resource.data.word.size() >= 1
          && request.resource.data.word.size() <= 120
          // Gate out legacy clients once Phase 2 enforces tombstone-aware writes:
          && request.resource.data.clientSchema is int
          && request.resource.data.clientSchema >= 2;
        allow delete: if request.auth != null && request.auth.uid == uid;
      }

      match /tombstones/{senseId} {
        allow read: if request.auth != null && request.auth.uid == uid;
        allow create, update: if request.auth != null
          && request.auth.uid == uid
          && senseId.size() <= 160
          && request.resource.data.keys().size() <= 6
          && request.resource.data.id is string
          && request.resource.data.deletedAt is int
          && request.resource.data.generation is int
          && request.resource.data.generation >= 1;
        allow delete: if request.auth != null && request.auth.uid == uid;
      }

      match /meta/{docId} {
        allow read: if request.auth != null && request.auth.uid == uid;
        allow create, update: if request.auth != null
          && request.auth.uid == uid
          && docId in ['preferences', 'readingProgress', 'readingTelemetry']
          && request.resource.data.keys().size() <= 25;
        allow delete: if request.auth != null && request.auth.uid == uid;
      }
    }
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

---

## 4. Two-Phase Rollout Plan & Legacy Client Protection

- **Phase 1 (Deploy Rules allowing `/tombstones/{senseId}` + Deploy Client v2):**
  - Deploy Rules **without** `clientSchema >= 2` requirement on `/senses` first so existing cached clients don't break immediately.
  - Deploy Client v2 which writes `clientSchema: 2` + `generation` on senses and reads/writes `/tombstones/{senseId}`.
- **Phase 2 (Enforce `clientSchema >= 2` & Generation Invariants in Rules after cache TTL / adoption window):**
  - Update `/senses/{senseId}` Rules to require `request.resource.data.clientSchema >= 2`.
  - **Limitations of `clientSchema >= 2`:** Old cached/offline clients still running v1 will receive `permission-denied` when reconnecting and attempting to flush v1 payloads.
  - **Offline Old-Client `permission-denied` & Data Preservation:** Old clients MUST NOT delete or clear local `pending_outbox` / `account_snapshots` on `permission-denied`; instead they preserve local data in IndexedDB, transition sync status to an upgrade-required / error state, and prompt the user to reload/update. Upon reload into Client v2, the preserved local outbox/senses are upgraded with `clientSchema: 2` and `generation` and flushed safely (after tombstone reconciliation).
  - **Billed Reads & `exists()`/`get()` Limits in Rules & Batch Writes:**
    - If Rules enforce generation monotonicity via `exists(/databases/$(database)/documents/users/$(uid)/tombstones/$(senseId))` or `get(...)` on `/senses/{senseId}` / `/tombstones/{senseId}`, each `exists()`/`get()` incurs **1 billed Firestore read** per document in a `writeBatch` (even if the write fails!) and Firestore Rules allow at most **10** `get()`/`exists()` calls per single-document request (or **20** per batch/transaction across all rules). Therefore, `writeBatch` operations that trigger cross-document `get()`/`exists()` checks must be kept small (or rely on `generation` comparison + `clientSchema >= 2` without exceeding Rules' 20-read transaction/batch budget).
    - **Server-side Generation Enforcement:** In Phase 2 Rules, `/senses/{senseId}` creation/update can check that if a tombstone exists at `/tombstones/$(senseId)`, `request.resource.data.generation > get(/databases/$(database)/documents/users/$(uid)/tombstones/$(senseId)).data.generation` (or disallow lower-generation overwrites on existing docs).
- **IndexedDB `VersionError` & No-Downgrade Rule:**
  - `saga_account_snapshots_db` upgraded to `v2` (`pending_outbox` store) cannot be rolled back to `v1` code in the same browser profile without triggering IndexedDB `VersionError`. Any rollback must be a forward-fix (keep `SNAPSHOTS_DB_VERSION >= 2` or bump version) rather than reverting to `v1`.

---

## 5. Cost, Storage & Rollback

- **Operation Cost:** +1 write to `/tombstones/{senseId}` + 1 delete on `/senses/{senseId}` per deletion; initial reconciliation reads `T` tombstone docs (or incremental query `deletedAt > lastTombstoneSyncAt`). No impact on `1 MiB` meta document limits.
- **Tombstone Retention:** Do NOT auto-prune tombstones until all active client sessions have synced past a verified watermark; if pruned later, must only prune after full device watermark confirmation.
- **Rollback:** Phase 1 is backwards-compatible (reverting Client v2 leaves `/tombstones` untouched). Phase 2 Rules can be relaxed to Phase 1 Rules in < 1 minute without data loss.

---

## 6. Test Plan (Before Phase 1/2 Release)

1. Emulator Rules test: UID isolation on `/tombstones/{senseId}`, schema bounds, `clientSchema >= 2` rejection of old clients.
2. Device A deletes word while Device B is offline → B reconnects → word deleted on B, not resurrected.
3. Concurrent update on B + delete on A → tombstone wins at equal generation.
4. Intentional re-add on A (`generation = g + 1`) → stale replay from B (`generation = g`) does not overwrite or get deleted.
5. Old client write rejected with `permission-denied` in Phase 2 without crashing.
