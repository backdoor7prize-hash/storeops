# StoreOps Security Specification (Phase 0 TDD)

## Data Invariants

1. **Bootstrap Lock**: Only one first-admin bootstrap can ever succeed. Once `/config/bootstrap` exists, creating an `admin` account is strictly limited to an already active admin.
2. **Active Status Gate**: Any user with `users/{uid}.active != true` loses all read/write access across every store, inventory, expense, staff directory, and audit log collection immediately.
3. **Zero Self-Escalation**: Non-admin users can never modify their own `users/{uid}` document (`role`, `assignedStoreIds`, `permissions`, `active`).
4. **Store Scoping**: Non-admin users can only read or mutate `stores`, `inventory`, and `expenses` where `storeId` is inside their own `users/{uid}.assignedStoreIds`. They can never change `storeId` on an existing inventory item.
5. **Module Permissions**:
   - Inventory read requires `viewInventory`; create requires `addInventory`; update requires `editInventory`; delete is admin-only.
   - Expense read requires `viewExpenses`; create requires `addExpenses`; update and delete are admin-only.
   - Coworker directory read requires `viewStaff` and reads strictly from the PII-free `/staffDirectory` split collection.
6. **PII Isolation**: `/users` list queries are strictly admin-only. Employees can only `get` their own `/users/{uid}` record.
7. **Immutable Audit Trail**: `/auditLogs` records are append-only (`update` and `delete` denied even for admins), must carry `actorUid == request.auth.uid`, and must use `request.time`.
8. **Future Excess Inventory Isolation**: Phase 2 collections (`/excessRequests`, `/excessRequests/{id}/adminRouting/source`, `/maintenanceTickets`, `/tasks`, `/notifications`) are locked deny-all in Phase 1. By schema design, `sourceStoreId` is never placed in the employee-readable `excessRequests` document.
9. **Server Timestamps & Strict Keys**: Every create enforces `hasAll` + `hasOnly` and `createdAt == request.time`; every update enforces schema validation, `affectedKeys().hasOnly(...)`, immutable identity/parent fields, and `updatedAt == request.time`.

## The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)

1. **Privilege Self-Escalation**: Employee updates `/users/{self}` with `{ "role": "admin" }`.
2. **Permission Self-Grant**: Employee updates `/users/{self}` with `{ "permissions": { "viewExpenses": true, ... } }`.
3. **Store Hopping on Profile**: Employee updates `/users/{self}` with `{ "assignedStoreIds": ["store-other"] }`.
4. **Cross-Store Inventory Read**: Employee assigned to `store-a` queries `/inventory` with `where("storeId", "==", "store-b")`.
5. **Cross-Store Inventory Move**: Employee with `editInventory` updates item in `store-a` to `{ "storeId": "store-b" }`.
6. **Deactivated Account Write**: User with `active: false` attempts to create an `/inventory` or `/expenses` document.
7. **Expense Tampering**: Employee with `addExpenses` (no edit right) updates an existing `/expenses/{id}` `amountUsd`.
8. **Audit Log Forgery**: Employee creates `/auditLogs/{id}` with `actorUid: "<admin-uid>"` or updates an existing log entry.
9. **PII Scraping**: Employee with `viewStaff` runs a list query on `/users` to harvest employee emails.
10. **Shadow / Ghost Field Injection**: Admin or employee creates `/inventory/{id}` with an extra undocumented field `{ "isVerified": true }`.
11. **Timestamp Forgery / Backdating**: User creates `/expenses/{id}` with a client-supplied `createdAt` timestamp instead of `serverTimestamp()`.
12. **Second Admin Bootstrap Attack**: Signed-in user attempts to create `/config/bootstrap` or `/users/{self}` with `role: "admin"` after bootstrap is already initialized.
