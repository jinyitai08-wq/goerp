# Firestore Zero-Trust Security Specification (`security_spec.md`)

## 1. Data Invariants & Architectural Threat Model

1. **Global Default-Deny Catch-All**: Any collection or subcollection not explicitly matched in `firestore.rules` MUST deny all reads and writes (`match /{document=**} { allow read, write: if false; }`).
2. **Strict `docKey` Allowlisting on `/scratch_lottery_store/{docKey}`**: Only the 38 known sync mirror keys (`products`, `scratch_products_v1`, `inventory_tx`, `scratch_inventory_tx_v1`, etc.) and immutable archive chunk IDs matching `^scratch_[a-z0-9_]+_v1__arc_[0-9]{10,16}_[0-9]{1,4}_[a-zA-Z0-9]{2,16}$` may be read or written. Arbitrary document ID injection (`junk_1500_bytes`, `malicious_doc`) is strictly rejected.
3. **Anti-Shadow-Field Validation (`hasAll` + `hasOnly`)**: `/scratch_lottery_store/{docKey}` writes MUST require `['payload', 'updatedAt', 'clientId']` and allow ONLY `['payload', 'updatedAt', 'timestamp', 'clientId', 'removed', 'archives', 'clearedAt', 'ops', 'rev', 'version', 'updatedBy']` with strict type & size bounds on every field.
4. **Immutable Archive Chunk Protection**: Once an archive chunk document (`__arc_`) is created in `/scratch_lottery_store/{docKey}`, `update` and `delete` by non-HQ callers are denied so historical ledger chunks cannot be silently overwritten or wiped.
5. **No Open Reads (`if true` Forbidden) & No Unbounded Collection Scraping**: Every `allow get` checks `isValidId(docId)` or `isAllowedStoreDocKey(docKey)`; `allow list` is omitted/denied on operational mirror and normalized collections because the application exclusively performs targeted document lookups (`getDoc` / `onSnapshot(docRef)`).
6. **PII Isolation & Anti-Self-Promotion on `/users/{uid}`**: Reading `/users/{uid}` is strictly isolated to `isOwner(uid) || isHQ()`. Users creating or updating their own `/users/{uid}` document cannot self-assign `admin` / `hq_*` roles unless `isHQ()` is true (backed by `/admins/$(uid)` or verified bootstrapped admin `jinyitai08@gmail.com` with `email_verified == true`).
7. **Zero Plaintext Passwords**: Plaintext `password` fields are forbidden across `/users/{uid}`, `/scratch_users_v1/{docId}`, and `/scratch_accounts_v1/{docId}`; `passwordHash` must be a bounded SHA-256 hex/hash string (`32..128` chars).
8. **5-Year Statutory Tamper-Proof Logs**: `/scratch_inventory_tx_v1`, `/scratch_audit_logs_v1`, `/scratch_login_logs_v1`, `/inventory_tx`, `/audit_logs`, and `/login_logs` strictly enforce `allow delete: if false;`.

---

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)

1. **Arbitrary DocKey Injection on `/scratch_lottery_store`**:
   - Path: `/scratch_lottery_store/attacker_arbitrary_bucket`
   - Payload: `{ "payload": [], "updatedAt": "2026-12-02T10:00:00Z", "clientId": "evil_client" }`
2. **Shadow / Ghost Field Injection on `/scratch_lottery_store/products`**:
   - Path: `/scratch_lottery_store/products`
   - Payload: `{ "payload": [], "updatedAt": "2026-12-02T10:00:00Z", "clientId": "client_123", "isVerifiedAdmin": true }`
3. **Oversized Array Denial-of-Wallet on `/scratch_lottery_store/sales`**:
   - Path: `/scratch_lottery_store/sales`
   - Payload: `{ "payload": ["...2000 items..."], "updatedAt": "2026-12-02T10:00:00Z", "clientId": "client_123" }`
4. **Archive Chunk Tampering (`update` on immutable `__arc_` chunk)**:
   - Path: `/scratch_lottery_store/scratch_inventory_tx_v1__arc_1796234678096_0_l1tgim`
   - Payload: `{ "payload": [], "updatedAt": "2026-12-02T10:00:00Z", "clientId": "attacker_wipe" }`
5. **Plaintext Password Injection on `/scratch_accounts_v1/ma-c1`**:
   - Path: `/scratch_accounts_v1/ma-c1`
   - Payload: `{ "id": "ma-c1", "username": "ma-c1", "role": "branch_staff", "storeId": "BRANCH_A", "password": "PlaintextSecret123" }`
6. **ID Mismatch Poisoning on `/scratch_products_v1/scratch-200-7244`**:
   - Path: `/scratch_products_v1/scratch-200-7244`
   - Payload: `{ "id": "different-id", "gameNo": "5171", "name": "獎金射手", "denomination": 200, "ticketsPerBook": 100 }`
7. **Invalid Denomination / Negative Price Poisoning on `/scratch_products_v1/scratch-200-7244`**:
   - Path: `/scratch_products_v1/scratch-200-7244`
   - Payload: `{ "id": "scratch-200-7244", "gameNo": "5171", "name": "獎金射手", "denomination": -100, "ticketsPerBook": 0 }`
8. **Invalid Store Enum on `/scratch_sales_v1/sale-1`**:
   - Path: `/scratch_sales_v1/sale-1`
   - Payload: `{ "id": "sale-1", "saleNo": "SO-001", "storeId": "FAKE_STORE", "totalAmount": 200 }`
9. **Tampering / Deleting 5-Year Statutory Audit Log (`/scratch_audit_logs_v1/audit-1`)**:
   - Operation: `deleteDoc(doc(db, 'scratch_audit_logs_v1', 'audit-1'))`
10. **PII Blanket Read on `/users/other-uid`**:
    - Operation: Unauthenticated or non-owner `getDoc(doc(db, 'users', 'victim-uid'))`
11. **Privilege Escalation (`role: 'admin'`) on `/users/attacker-uid`**:
    - Path: `/users/attacker-uid` (signed in as `attacker-uid` with `email: "spoof@example.com"`)
    - Payload: `{ "id": "attacker-uid", "name": "Attacker", "role": "admin", "storeId": "HQ" }`
12. **Unverified Admin Email Spoofing (`email_verified == false`)**:
    - Caller token: `{ "email": "jinyitai08@gmail.com", "email_verified": false }` attempting `deleteDoc(doc(db, 'scratch_lottery_store', 'products'))`
