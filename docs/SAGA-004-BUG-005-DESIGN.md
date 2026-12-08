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
- **Phase 2 (Enforce `clientSchema >= 2` in Rules after cache TTL / adoption window):**
  - Update `/senses/{senseId}` Rules to require `request.resource.data.clientSchema >= 2`.
  - Any stale offline/cached old client attempting to re-upload a deleted sense receives `permission-denied`, preventing resurrection.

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
