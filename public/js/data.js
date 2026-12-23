import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import { getFirebase, createSecondaryEmployeeAuthUser } from './firebase.js';
import { handleFirestoreError, OperationType } from './error-handler.js';
import {
  ID_REGEX,
  SKU_REGEX,
  ISO_DATE_REGEX,
  LIMITS,
  adminPermissions,
  emptyPermissions,
  safeText,
  todayIso,
  currentMonthPrefix,
  daysUntilDate,
} from './schema.js';
import { validateEmployeeId } from './auth-utils.js';

function makeDocId(prefix) {
  const rand = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
  const id = `${prefix}-${Date.now().toString(36)}-${rand}`;
  return id.slice(0, LIMITS.idMax);
}

function makeAuditEntry(actor, action, collectionName, documentId, storeId, summary) {
  return {
    actorUid: actor.uid,
    actorName: safeText(actor.name || actor.employeeId || 'User', LIMITS.nameMax),
    actorEmployeeId: safeText(actor.employeeId || 'ADMIN', LIMITS.employeeIdMax).toUpperCase(),
    action,
    collectionName,
    documentId: safeText(documentId, LIMITS.idMax),
    storeId: storeId ? safeText(storeId, LIMITS.idMax) : '',
    summary: safeText(summary, LIMITS.summaryMax),
    timestamp: serverTimestamp(),
  };
}

function sanitizeAssignedStoreIds(list) {
  const unique = [];
  for (const id of list || []) {
    const clean = safeText(id, LIMITS.idMax);
    if (clean && ID_REGEX.test(clean) && !unique.includes(clean)) {
      unique.push(clean);
    }
    if (unique.length >= LIMITS.maxAssignedStores) break;
  }
  return unique;
}

function sanitizePermissions(raw) {
  const base = emptyPermissions();
  for (const key of Object.keys(base)) {
    base[key] = Boolean(raw?.[key]);
  }
  return base;
}

// ---------------------------------------------------------------------------
// Bootstrap & User Profile
// ---------------------------------------------------------------------------
export async function checkBootstrapInitialized() {
  const { db } = getFirebase();
  try {
    const snap = await getDoc(doc(db, 'config', 'bootstrap'));
    return snap.exists() && snap.data()?.initialized === true;
  } catch (err) {
    // Do not throw if permission/offline on initial check; log cleanly
    console.warn('Bootstrap check warning:', err?.message || err);
    return true; // Fail closed: show Sign In unless confirmed uninitialized
  }
}

export async function claimFirstAdmin({ uid, employeeId, email, name, jobRole }) {
  const { db } = getFirebase();
  const empCheck = validateEmployeeId(employeeId);
  if (!empCheck.ok) throw new Error(empCheck.error);
  const cleanName = safeText(name, LIMITS.nameMax);
  const cleanRole = safeText(jobRole || 'Owner', LIMITS.jobRoleMax) || 'Owner';
  if (!cleanName) throw new Error('Full name is required.');

  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.set(doc(db, 'config', 'bootstrap'), {
    initialized: true,
    initializedAt: now,
  });

  batch.set(doc(db, 'config', 'adminDirectory'), {
    adminUids: [uid],
    updatedAt: now,
  });

  batch.set(doc(db, 'users', uid), {
    uid,
    employeeId: empCheck.id,
    email: email.toLowerCase(),
    name: cleanName,
    jobRole: cleanRole,
    role: 'admin',
    assignedStoreIds: [],
    permissions: adminPermissions(),
    active: true,
    createdBy: uid,
    createdByName: cleanName,
    createdAt: now,
    updatedBy: uid,
    updatedByName: cleanName,
    updatedAt: now,
  });

  batch.set(doc(db, 'staffDirectory', uid), {
    uid,
    employeeId: empCheck.id,
    name: cleanName,
    jobRole: cleanRole,
    role: 'admin',
    assignedStoreIds: [],
    active: true,
    updatedAt: now,
    updatedBy: uid,
  });

  const logId = makeDocId('log');
  batch.set(
    doc(db, 'auditLogs', logId),
    makeAuditEntry(
      { uid, name: cleanName, employeeId: empCheck.id },
      'bootstrap',
      'config',
      'bootstrap',
      '',
      `Initial admin account claimed by ${cleanName} (${empCheck.id}).`
    )
  );

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'config/bootstrap');
  }
}

export async function fetchUserProfile(uid) {
  const { db } = getFirebase();
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
}

export async function ensureOwnerGoogleProfile(firebaseUser) {
  const { db } = getFirebase();
  const uid = firebaseUser.uid;
  const email = (firebaseUser.email || '').toLowerCase();
  const existing = await fetchUserProfile(uid);
  if (existing) return existing;

  const bootstrapSnap = await getDoc(doc(db, 'config', 'bootstrap')).catch(() => null);
  const alreadyBootstrapped = Boolean(bootstrapSnap?.exists() && bootstrapSnap.data()?.initialized === true);

  const cleanName = safeText(firebaseUser.displayName || 'StoreOps Owner', LIMITS.nameMax) || 'StoreOps Owner';
  const employeeId = 'OWNER';
  const now = serverTimestamp();
  const batch = writeBatch(db);

  if (!alreadyBootstrapped) {
    batch.set(doc(db, 'config', 'bootstrap'), {
      initialized: true,
      initializedAt: now,
    });
    batch.set(doc(db, 'config', 'adminDirectory'), {
      adminUids: [uid],
      updatedAt: now,
    });
  }

  batch.set(doc(db, 'users', uid), {
    uid,
    employeeId,
    email,
    name: cleanName,
    jobRole: 'Owner',
    role: 'admin',
    assignedStoreIds: [],
    permissions: adminPermissions(),
    active: true,
    createdBy: uid,
    createdByName: cleanName,
    createdAt: now,
    updatedBy: uid,
    updatedByName: cleanName,
    updatedAt: now,
  });

  batch.set(doc(db, 'staffDirectory', uid), {
    uid,
    employeeId,
    name: cleanName,
    jobRole: 'Owner',
    role: 'admin',
    assignedStoreIds: [],
    active: true,
    updatedAt: now,
    updatedBy: uid,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      { uid, name: cleanName, employeeId },
      alreadyBootstrapped ? 'create' : 'bootstrap',
      alreadyBootstrapped ? 'users' : 'config',
      alreadyBootstrapped ? uid : 'bootstrap',
      '',
      `Authorized owner admin account ${cleanName} (${email}) via Google Sign-In.`
    )
  );

  try {
    await batch.commit();
    return await fetchUserProfile(uid);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------
export async function listStores(profile) {
  const { db } = getFirebase();
  try {
    let q;
    if (profile.role === 'admin') {
      q = query(collection(db, 'stores'), orderBy('name'), limit(200));
    } else {
      const storeIds = sanitizeAssignedStoreIds(profile.assignedStoreIds);
      if (storeIds.length === 0) return [];
      q = query(
        collection(db, 'stores'),
        where('storeId', 'in', storeIds.slice(0, 25)),
        limit(200)
      );
    }
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => a.name.localeCompare(b.name));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'stores');
  }
}

export async function createStore(actor, payload) {
  const { db } = getFirebase();
  const name = safeText(payload.name, LIMITS.storeNameMax);
  const address = safeText(payload.address, LIMITS.addressMax);
  const type = payload.type;
  if (!name) throw new Error('Store name is required.');
  if (address.length < LIMITS.addressMin) throw new Error('Address must be at least 3 characters.');
  if (!['grocery', 'gas_station', 'combined'].includes(type)) throw new Error('Select a valid store type.');

  const storeId = makeDocId('st');
  const now = serverTimestamp();
  const batch = writeBatch(db);

  batch.set(doc(db, 'stores', storeId), {
    storeId,
    name,
    type,
    address,
    active: true,
    createdBy: actor.uid,
    createdByName: safeText(actor.name, LIMITS.nameMax),
    createdAt: now,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(actor, 'create', 'stores', storeId, storeId, `Added store "${name}" (${type}).`)
  );

  try {
    await batch.commit();
    return storeId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `stores/${storeId}`);
  }
}

export async function updateStore(actor, existingStore, payload) {
  const { db } = getFirebase();
  const name = safeText(payload.name, LIMITS.storeNameMax);
  const address = safeText(payload.address, LIMITS.addressMax);
  const type = payload.type;
  if (!name) throw new Error('Store name is required.');
  if (address.length < LIMITS.addressMin) throw new Error('Address must be at least 3 characters.');
  if (!['grocery', 'gas_station', 'combined'].includes(type)) throw new Error('Select a valid store type.');

  const storeId = existingStore.storeId || existingStore.id;
  const batch = writeBatch(db);
  batch.update(doc(db, 'stores', storeId), {
    name,
    type,
    address,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: serverTimestamp(),
  });
  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(actor, 'update', 'stores', storeId, storeId, `Updated store "${name}".`)
  );

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stores/${storeId}`);
  }
}

export async function setStoreActive(actor, existingStore, active) {
  const { db } = getFirebase();
  const storeId = existingStore.storeId || existingStore.id;
  const batch = writeBatch(db);
  batch.update(doc(db, 'stores', storeId), {
    active: Boolean(active),
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: serverTimestamp(),
  });
  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      active ? 'reactivate' : 'deactivate',
      'stores',
      storeId,
      storeId,
      `${active ? 'Reactivated' : 'Deactivated'} store "${existingStore.name}".`
    )
  );
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stores/${storeId}`);
  }
}

// ---------------------------------------------------------------------------
// Staff / Users (Admin reads /users; employees with viewStaff read /staffDirectory)
// ---------------------------------------------------------------------------
export async function listUsersForAdmin() {
  const { db } = getFirebase();
  try {
    const q = query(collection(db, 'users'), limit(300));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => (a.employeeId || '').localeCompare(b.employeeId || ''));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function listStaffDirectoryForEmployee(profile) {
  const { db } = getFirebase();
  const storeIds = sanitizeAssignedStoreIds(profile.assignedStoreIds);
  if (storeIds.length === 0) return [];
  try {
    const q = query(
      collection(db, 'staffDirectory'),
      where('assignedStoreIds', 'array-contains-any', storeIds.slice(0, 25)),
      limit(300)
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'staffDirectory');
  }
}

export async function createEmployee(actor, payload) {
  const { db } = getFirebase();
  const empCheck = validateEmployeeId(payload.employeeId);
  if (!empCheck.ok) throw new Error(empCheck.error);
  const name = safeText(payload.name, LIMITS.nameMax);
  const jobRole = safeText(payload.jobRole, LIMITS.jobRoleMax);
  const role = payload.role === 'admin' ? 'admin' : 'employee';
  const password = String(payload.password || '');
  const assignedStoreIds = sanitizeAssignedStoreIds(payload.assignedStoreIds);
  const permissions = role === 'admin' ? adminPermissions() : sanitizePermissions(payload.permissions);

  if (!name) throw new Error('Employee name is required.');
  if (!jobRole) throw new Error('Job role is required.');
  if (password.length < 8) throw new Error('Initial password must be at least 8 characters.');

  // Step 1: Create Auth login via secondary app (keeps admin signed in)
  const newUid = await createSecondaryEmployeeAuthUser(empCheck.email, password);

  // Step 2: Atomically write private profile, PII-free directory entry, and audit log
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, 'users', newUid), {
    uid: newUid,
    employeeId: empCheck.id,
    email: empCheck.email,
    name,
    jobRole,
    role,
    assignedStoreIds,
    permissions,
    active: true,
    createdBy: actor.uid,
    createdByName: safeText(actor.name, LIMITS.nameMax),
    createdAt: now,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.set(doc(db, 'staffDirectory', newUid), {
    uid: newUid,
    employeeId: empCheck.id,
    name,
    jobRole,
    role,
    assignedStoreIds,
    active: true,
    updatedAt: now,
    updatedBy: actor.uid,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'create',
      'users',
      newUid,
      assignedStoreIds[0] || '',
      `Added ${role} ${name} (${empCheck.id}) with ${assignedStoreIds.length} assigned store(s).`
    )
  );

  try {
    await batch.commit();
    if (role === 'admin') {
      await syncAdminDirectorySafely();
    }
    return newUid;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${newUid}`);
  }
}

export async function updateEmployee(actor, existingUser, payload) {
  const { db } = getFirebase();
  const name = safeText(payload.name, LIMITS.nameMax);
  const jobRole = safeText(payload.jobRole, LIMITS.jobRoleMax);
  const role = payload.role === 'admin' ? 'admin' : 'employee';
  const assignedStoreIds = sanitizeAssignedStoreIds(payload.assignedStoreIds);
  const permissions = role === 'admin' ? adminPermissions() : sanitizePermissions(payload.permissions);

  if (!name) throw new Error('Employee name is required.');
  if (!jobRole) throw new Error('Job role is required.');
  if (existingUser.uid === actor.uid && role !== 'admin') {
    throw new Error('You cannot remove admin access from your own active account.');
  }

  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', existingUser.uid), {
    name,
    jobRole,
    role,
    assignedStoreIds,
    permissions,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.update(doc(db, 'staffDirectory', existingUser.uid), {
    name,
    jobRole,
    role,
    assignedStoreIds,
    updatedAt: now,
    updatedBy: actor.uid,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'update',
      'users',
      existingUser.uid,
      assignedStoreIds[0] || '',
      `Updated ${name} (${existingUser.employeeId}): role=${role}, stores=${assignedStoreIds.length}.`
    )
  );

  try {
    await batch.commit();
    if (role === 'admin' || existingUser.role === 'admin') {
      await syncAdminDirectorySafely();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${existingUser.uid}`);
  }
}

export async function setEmployeeActive(actor, existingUser, active) {
  const { db } = getFirebase();
  if (existingUser.uid === actor.uid && !active) {
    throw new Error('You cannot deactivate your own active admin account.');
  }

  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', existingUser.uid), {
    active: Boolean(active),
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.update(doc(db, 'staffDirectory', existingUser.uid), {
    active: Boolean(active),
    updatedAt: now,
    updatedBy: actor.uid,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      active ? 'reactivate' : 'deactivate',
      'users',
      existingUser.uid,
      existingUser.assignedStoreIds?.[0] || '',
      `${active ? 'Reactivated' : 'Deactivated'} ${existingUser.name} (${existingUser.employeeId}).`
    )
  );

  try {
    await batch.commit();
    if (existingUser.role === 'admin') {
      await syncAdminDirectorySafely();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${existingUser.uid}`);
  }
}

async function syncAdminDirectorySafely() {
  try {
    const { syncAdminDirectory } = await import('./phase2.js');
    await syncAdminDirectory();
  } catch (err) {
    console.warn('Admin directory sync skipped:', err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------
export async function listInventory(profile, filterStoreId = '') {
  const { db } = getFirebase();
  try {
    let q;
    if (profile.role === 'admin') {
      q = filterStoreId
        ? query(collection(db, 'inventory'), where('storeId', '==', filterStoreId), limit(500))
        : query(collection(db, 'inventory'), limit(500));
    } else {
      const storeIds = sanitizeAssignedStoreIds(profile.assignedStoreIds);
      if (storeIds.length === 0) return [];
      const target = filterStoreId && storeIds.includes(filterStoreId) ? [filterStoreId] : storeIds.slice(0, 25);
      q = query(
        collection(db, 'inventory'),
        target.length === 1 ? where('storeId', '==', target[0]) : where('storeId', 'in', target),
        limit(500)
      );
    }
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => (a.item || '').localeCompare(b.item || ''));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'inventory');
  }
}

function validateInventoryPayload(payload) {
  const storeId = safeText(payload.storeId, LIMITS.idMax);
  const item = safeText(payload.item, LIMITS.itemMax);
  const sku = safeText(payload.sku, LIMITS.skuMax);
  const quantity = Number(payload.quantity);
  const unit = payload.unit;
  const expiryDate = safeText(payload.expiryDate || '', 10);

  if (!storeId || !ID_REGEX.test(storeId)) throw new Error('Select a valid store.');
  if (!item) throw new Error('Item name is required.');
  if (!sku || !SKU_REGEX.test(sku)) throw new Error('SKU can only contain letters, numbers, hyphens, underscores, and dots.');
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > LIMITS.maxNumericValue) {
    throw new Error('Quantity must be a valid non-negative number.');
  }
  if (!['each', 'case', 'box', 'lb', 'oz', 'gal', 'pack', 'pallet'].includes(unit)) {
    throw new Error('Select a valid unit.');
  }
  if (expiryDate && !ISO_DATE_REGEX.test(expiryDate)) {
    throw new Error('Expiry date must use YYYY-MM-DD format.');
  }
  return { storeId, item, sku, quantity, unit, expiryDate };
}

export async function createInventoryItem(actor, payload) {
  const { db } = getFirebase();
  const data = validateInventoryPayload(payload);
  const itemId = makeDocId('inv');
  const now = serverTimestamp();
  const batch = writeBatch(db);

  batch.set(doc(db, 'inventory', itemId), {
    ...data,
    createdBy: actor.uid,
    createdByName: safeText(actor.name, LIMITS.nameMax),
    createdAt: now,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'create',
      'inventory',
      itemId,
      data.storeId,
      `Added "${data.item}" (SKU ${data.sku}) — ${data.quantity} ${data.unit}.`
    )
  );

  try {
    await batch.commit();
    return itemId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `inventory/${itemId}`);
  }
}

export async function updateInventoryItem(actor, existingItem, payload) {
  const { db } = getFirebase();
  const data = validateInventoryPayload({ ...payload, storeId: existingItem.storeId });
  const batch = writeBatch(db);

  batch.update(doc(db, 'inventory', existingItem.id), {
    item: data.item,
    sku: data.sku,
    quantity: data.quantity,
    unit: data.unit,
    expiryDate: data.expiryDate,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: serverTimestamp(),
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'update',
      'inventory',
      existingItem.id,
      existingItem.storeId,
      `Updated "${data.item}" (SKU ${data.sku}): ${existingItem.quantity} → ${data.quantity} ${data.unit}.`
    )
  );

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `inventory/${existingItem.id}`);
  }
}

export async function deleteInventoryItem(actor, existingItem) {
  const { db } = getFirebase();
  const batch = writeBatch(db);
  batch.delete(doc(db, 'inventory', existingItem.id));
  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'delete',
      'inventory',
      existingItem.id,
      existingItem.storeId,
      `Deleted inventory item "${existingItem.item}" (SKU ${existingItem.sku}).`
    )
  );
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `inventory/${existingItem.id}`);
  }
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------
export async function listExpenses(profile, filterStoreId = '') {
  const { db } = getFirebase();
  try {
    let q;
    if (profile.role === 'admin') {
      q = filterStoreId
        ? query(collection(db, 'expenses'), where('storeId', '==', filterStoreId), limit(500))
        : query(collection(db, 'expenses'), limit(500));
    } else {
      const storeIds = sanitizeAssignedStoreIds(profile.assignedStoreIds);
      if (storeIds.length === 0) return [];
      const target = filterStoreId && storeIds.includes(filterStoreId) ? [filterStoreId] : storeIds.slice(0, 25);
      q = query(
        collection(db, 'expenses'),
        target.length === 1 ? where('storeId', '==', target[0]) : where('storeId', 'in', target),
        limit(500)
      );
    }
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'expenses');
  }
}

function validateExpensePayload(payload) {
  const storeId = safeText(payload.storeId, LIMITS.idMax);
  const category = payload.category;
  const amountUsd = Math.round(Number(payload.amountUsd) * 100) / 100;
  const date = safeText(payload.date || todayIso(), 10);
  const note = safeText(payload.note || '', LIMITS.noteMax);

  if (!storeId || !ID_REGEX.test(storeId)) throw new Error('Select a valid store.');
  if (!['fuel_supply', 'inventory_restock', 'utilities', 'maintenance', 'payroll', 'supplies', 'vendor', 'other'].includes(category)) {
    throw new Error('Select a valid expense category.');
  }
  if (!Number.isFinite(amountUsd) || amountUsd < 0 || amountUsd > LIMITS.maxNumericValue) {
    throw new Error('Amount must be a valid non-negative USD figure.');
  }
  if (!ISO_DATE_REGEX.test(date)) {
    throw new Error('Date must use YYYY-MM-DD format.');
  }
  return { storeId, category, amountUsd, date, note };
}

export async function createExpense(actor, payload) {
  const { db } = getFirebase();
  const data = validateExpensePayload(payload);
  const expId = makeDocId('exp');
  const now = serverTimestamp();
  const batch = writeBatch(db);

  batch.set(doc(db, 'expenses', expId), {
    ...data,
    createdBy: actor.uid,
    createdByName: safeText(actor.name, LIMITS.nameMax),
    createdAt: now,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: now,
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'create',
      'expenses',
      expId,
      data.storeId,
      `Logged ${data.category} expense of $${data.amountUsd.toFixed(2)} on ${data.date}.`
    )
  );

  try {
    await batch.commit();
    return expId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `expenses/${expId}`);
  }
}

export async function updateExpense(actor, existingExpense, payload) {
  const { db } = getFirebase();
  const data = validateExpensePayload({ ...payload, storeId: existingExpense.storeId });
  const batch = writeBatch(db);

  batch.update(doc(db, 'expenses', existingExpense.id), {
    category: data.category,
    amountUsd: data.amountUsd,
    date: data.date,
    note: data.note,
    updatedBy: actor.uid,
    updatedByName: safeText(actor.name, LIMITS.nameMax),
    updatedAt: serverTimestamp(),
  });

  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'update',
      'expenses',
      existingExpense.id,
      existingExpense.storeId,
      `Updated ${data.category} expense to $${data.amountUsd.toFixed(2)} (${data.date}).`
    )
  );

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `expenses/${existingExpense.id}`);
  }
}

export async function deleteExpense(actor, existingExpense) {
  const { db } = getFirebase();
  const batch = writeBatch(db);
  batch.delete(doc(db, 'expenses', existingExpense.id));
  batch.set(
    doc(db, 'auditLogs', makeDocId('log')),
    makeAuditEntry(
      actor,
      'delete',
      'expenses',
      existingExpense.id,
      existingExpense.storeId,
      `Deleted ${existingExpense.category} expense of $${Number(existingExpense.amountUsd || 0).toFixed(2)}.`
    )
  );
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `expenses/${existingExpense.id}`);
  }
}

// ---------------------------------------------------------------------------
// Audit Logs (Admin only)
// ---------------------------------------------------------------------------
export async function listAuditLogs() {
  const { db } = getFirebase();
  try {
    const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(400));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'auditLogs');
  }
}

// ---------------------------------------------------------------------------
// Dashboard Aggregation
// ---------------------------------------------------------------------------
export function computeAdminMetrics({ stores, users, inventory, expenses }) {
  const activeStores = stores.filter((s) => s.active).length;
  const activeStaff = users.filter((u) => u.active).length;

  const expiringItems = inventory
    .map((item) => ({ ...item, daysLeft: daysUntilDate(item.expiryDate) }))
    .filter((item) => item.daysLeft !== null && item.daysLeft <= 30)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const monthPrefix = currentMonthPrefix();
  const monthExpenses = expenses.filter((e) => (e.date || '').startsWith(monthPrefix));
  const monthlyExpenseTotal = monthExpenses.reduce((sum, e) => sum + Number(e.amountUsd || 0), 0);

  return {
    activeStores,
    totalStores: stores.length,
    activeStaff,
    totalStaff: users.length,
    expiringCount: expiringItems.length,
    expiredCount: expiringItems.filter((i) => i.daysLeft < 0).length,
    expiringItems,
    monthlyExpenseTotal,
    monthExpenseCount: monthExpenses.length,
    monthPrefix,
  };
}
