import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import { getFirebase } from './firebase.js';
import { handleFirestoreError, OperationType } from './error-handler.js';
import {
  ID_REGEX,
  ISO_DATE_REGEX,
  LIMITS,
  TICKET_CATEGORIES,
  PRIORITIES,
  ALLOWED_ADMIN_TICKET_TRANSITIONS,
  ALLOWED_ADMIN_TASK_TRANSITIONS,
  ALLOWED_ASSIGNEE_TRANSITIONS,
  safeText,
  statusLabel,
} from './schema.js';

const OFFLINE_SAVE_ERROR = 'You are offline — this change was not saved.';

function makeId(prefix) {
  const rand = crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.slice(0, LIMITS.idMax);
}

function makeItemNumber(prefix) {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const bytes = new Uint8Array(4);
  if (crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 4; i++) suffix += chars[bytes[i] % chars.length];
  } else {
    for (let i = 0; i < 4; i++) suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}-${y}${m}${d}-${suffix}`;
}

function ensureOnline() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const err = new Error(OFFLINE_SAVE_ERROR);
    err.code = 'offline';
    err.friendlyMessage = OFFLINE_SAVE_ERROR;
    throw err;
  }
}

function rethrowTransactionError(err, op, path) {
  if (err?.code === 'offline') throw err;
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  if (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('client is offline')
  ) {
    const offlineErr = new Error(OFFLINE_SAVE_ERROR);
    offlineErr.code = 'offline';
    offlineErr.friendlyMessage = OFFLINE_SAVE_ERROR;
    throw offlineErr;
  }
  handleFirestoreError(err, op, path);
}

function actorFields(actor) {
  return {
    uid: actor.uid,
    name: safeText(actor.name || actor.employeeId || 'User', LIMITS.nameMax),
    employeeId: safeText(actor.employeeId || 'ADMIN', LIMITS.employeeIdMax).toUpperCase(),
  };
}

function historyPayload(actor, action, fromStatus, toStatus, note) {
  const a = actorFields(actor);
  return {
    action,
    note: safeText(note || '', LIMITS.historyNoteMax),
    fromStatus: safeText(fromStatus || '', 20),
    toStatus: safeText(toStatus || '', 20),
    actorUid: a.uid,
    actorName: a.name,
    actorEmployeeId: a.employeeId,
    timestamp: serverTimestamp(),
  };
}

function notificationPayload({ recipientUid, type, itemType, itemId, itemNumber, title, message, actor }) {
  const a = actorFields(actor);
  return {
    recipientUid,
    type,
    itemType,
    itemId,
    itemNumber: safeText(itemNumber, 32),
    title: safeText(title, LIMITS.notificationTitleMax),
    message: safeText(message, LIMITS.notificationMsgMax),
    actorUid: a.uid,
    actorName: a.name,
    read: false,
    createdAt: serverTimestamp(),
    readAt: null,
  };
}

function adminAuditPayload(actor, action, collectionName, documentId, storeId, summary) {
  const a = actorFields(actor);
  return {
    actorUid: a.uid,
    actorName: a.name,
    actorEmployeeId: a.employeeId,
    action,
    collectionName,
    documentId: safeText(documentId, LIMITS.idMax),
    storeId: storeId ? safeText(storeId, LIMITS.idMax) : '',
    summary: safeText(summary, LIMITS.summaryMax),
    timestamp: serverTimestamp(),
  };
}

function sortByUpdatedDesc(items) {
  return [...items].sort((a, b) => {
    const at = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const bt = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    return bt - at;
  });
}

function sortByCreatedDesc(items) {
  return [...items].sort((a, b) => {
    const at = a.createdAt?.toMillis ? a.createdAt.toMillis() : a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bt = b.createdAt?.toMillis ? b.createdAt.toMillis() : b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return bt - at;
  });
}

function sanitizeStoreIds(list) {
  const out = [];
  for (const id of list || []) {
    const clean = safeText(id, LIMITS.idMax);
    if (clean && ID_REGEX.test(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Admin Directory Sync (PII-free active admin UIDs for notification routing)
// ---------------------------------------------------------------------------
export async function syncAdminDirectory() {
  const { db } = getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'users'), where('role', '==', 'admin'), limit(50)));
    const adminUids = snap.docs
      .filter((d) => d.data()?.active === true)
      .map((d) => d.id)
      .filter((id) => ID_REGEX.test(id))
      .slice(0, 25);
    await setDoc(doc(db, 'config', 'adminDirectory'), {
      adminUids,
      updatedAt: serverTimestamp(),
    });
    return adminUids;
  } catch (err) {
    console.warn('Unable to sync adminDirectory:', err?.message || err);
    return [];
  }
}

export async function listActiveStaffForAssign() {
  const { db } = getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(300)));
    const active = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => u.active === true);
    active.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return active;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

// ---------------------------------------------------------------------------
// Scoped Live Subscriptions (always return unsubscribe function)
// ---------------------------------------------------------------------------
export function subscribeNotifications(uid, onData, onError) {
  const { db } = getFirebase();
  const q = query(
    collection(db, 'notifications'),
    where('recipientUid', '==', uid),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = sortByCreatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      onData(items);
    },
    (err) => {
      console.error('Notifications listener error:', err);
      if (onError) onError(err);
    }
  );
}

export async function markNotificationRead(notificationId) {
  ensureOnline();
  const { db } = getFirebase();
  try {
    await updateDoc(doc(db, 'notifications', notificationId), {
      read: true,
      readAt: serverTimestamp(),
    });
  } catch (err) {
    rethrowTransactionError(err, OperationType.UPDATE, `notifications/${notificationId}`);
  }
}

export function subscribeTickets(profile, onData, onError) {
  const { db } = getFirebase();
  if (profile.role === 'admin') {
    const q = query(collection(db, 'maintenanceTickets'), limit(300));
    return onSnapshot(
      q,
      (snap) => onData(sortByUpdatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() })))),
      (err) => {
        if (onError) onError(err);
      }
    );
  }

  const buckets = { raised: [], assigned: [], store: [] };
  const emit = () => {
    const map = new Map();
    for (const item of [...buckets.raised, ...buckets.assigned, ...buckets.store]) {
      map.set(item.id, item);
    }
    onData(sortByUpdatedDesc(Array.from(map.values())));
  };

  const unsubs = [];
  unsubs.push(
    onSnapshot(
      query(collection(db, 'maintenanceTickets'), where('raisedByUid', '==', profile.uid), limit(200)),
      (snap) => {
        buckets.raised = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        emit();
      },
      (err) => { if (onError) onError(err); }
    )
  );
  unsubs.push(
    onSnapshot(
      query(collection(db, 'maintenanceTickets'), where('assigneeUid', '==', profile.uid), limit(200)),
      (snap) => {
        buckets.assigned = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        emit();
      },
      (err) => { if (onError) onError(err); }
    )
  );

  const storeIds = sanitizeStoreIds(profile.assignedStoreIds);
  if (profile.permissions?.viewStoreTickets === true && storeIds.length > 0) {
    const storeQuery = storeIds.length === 1
      ? query(collection(db, 'maintenanceTickets'), where('storeId', '==', storeIds[0]), limit(200))
      : query(collection(db, 'maintenanceTickets'), where('storeId', 'in', storeIds), limit(200));
    unsubs.push(
      onSnapshot(
        storeQuery,
        (snap) => {
          buckets.store = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          emit();
        },
        (err) => { if (onError) onError(err); }
      )
    );
  }

  return () => unsubs.forEach((fn) => fn());
}

export function subscribeTasks(profile, onData, onError) {
  const { db } = getFirebase();
  const q = profile.role === 'admin'
    ? query(collection(db, 'tasks'), limit(300))
    : query(collection(db, 'tasks'), where('assigneeUid', '==', profile.uid), limit(200));

  return onSnapshot(
    q,
    (snap) => onData(sortByUpdatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() })))),
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeItemHistory(collectionName, itemId, onData, onError) {
  const { db } = getFirebase();
  const q = query(
    collection(db, collectionName, itemId, 'history'),
    orderBy('timestamp', 'desc'),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function getTicketById(ticketId) {
  const { db } = getFirebase();
  try {
    const snap = await getDoc(doc(db, 'maintenanceTickets', ticketId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `maintenanceTickets/${ticketId}`);
  }
}

export async function getTaskById(taskId) {
  const { db } = getFirebase();
  try {
    const snap = await getDoc(doc(db, 'tasks', taskId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `tasks/${taskId}`);
  }
}

// ---------------------------------------------------------------------------
// Ticket Mutations (Online-only atomic transactions with history + notifications)
// ---------------------------------------------------------------------------
export async function createTicket(actor, storeObj, payload) {
  ensureOnline();
  const { db } = getFirebase();
  const storeId = safeText(storeObj?.storeId || storeObj?.id, LIMITS.idMax);
  const storeName = safeText(storeObj?.name, LIMITS.storeNameMax);
  const title = safeText(payload.title, LIMITS.titleMax);
  const description = safeText(payload.description, LIMITS.descriptionMax);
  const category = payload.category;
  const priority = payload.priority;

  if (!storeId || !ID_REGEX.test(storeId) || !storeName) throw new Error('Select a valid assigned store.');
  if (title.length < 2) throw new Error('Ticket title must be at least 2 characters.');
  if (description.length < 2) throw new Error('Please describe the issue (at least 2 characters).');
  if (!TICKET_CATEGORIES.some((c) => c.value === category)) throw new Error('Select a valid category.');
  if (!PRIORITIES.some((p) => p.value === priority)) throw new Error('Select a valid priority.');

  const ticketId = makeId('tkt');
  const ticketNumber = makeItemNumber('TKT');
  const a = actorFields(actor);

  try {
    await runTransaction(db, async (tx) => {
      const adminDirSnap = await tx.get(doc(db, 'config', 'adminDirectory'));
      const adminUids = adminDirSnap.exists()
        ? (adminDirSnap.data()?.adminUids || []).filter((uid) => ID_REGEX.test(uid))
        : [];
      const recipients = actor.role === 'admin'
        ? adminUids.filter((uid) => uid !== actor.uid)
        : adminUids;

      const now = serverTimestamp();
      tx.set(doc(db, 'maintenanceTickets', ticketId), {
        ticketNumber,
        storeId,
        storeName,
        title,
        description,
        category,
        priority,
        status: 'open',
        raisedByUid: a.uid,
        raisedByName: a.name,
        raisedByEmployeeId: a.employeeId,
        assigneeUid: '',
        assigneeName: '',
        assigneeEmployeeId: '',
        noteCount: 0,
        createdAt: now,
        updatedAt: now,
        updatedByUid: a.uid,
        updatedByName: a.name,
        closedAt: null,
      });

      tx.set(
        doc(db, 'maintenanceTickets', ticketId, 'history', makeId('his')),
        historyPayload(actor, 'created', '', 'open', `Ticket raised for ${storeName}: ${title}`)
      );

      for (const recipientUid of recipients.slice(0, 15)) {
        tx.set(
          doc(db, 'notifications', makeId('ntf')),
          notificationPayload({
            recipientUid,
            type: 'ticket_created',
            itemType: 'ticket',
            itemId: ticketId,
            itemNumber: ticketNumber,
            title: `New ticket · ${ticketNumber}`,
            message: `${a.name} reported "${title}" at ${storeName} (${priority}).`,
            actor,
          })
        );
      }

      if (actor.role === 'admin') {
        tx.set(
          doc(db, 'auditLogs', makeId('log')),
          adminAuditPayload(actor, 'create', 'maintenanceTickets', ticketId, storeId, `Created ticket ${ticketNumber}: "${title}" at ${storeName}.`)
        );
      }
    });
    return { id: ticketId, ticketNumber };
  } catch (err) {
    rethrowTransactionError(err, OperationType.CREATE, `maintenanceTickets/${ticketId}`);
  }
}

export async function assignOrReassignTicket(actor, ticketId, assigneeObj, note = '') {
  ensureOnline();
  const { db } = getFirebase();
  if (actor.role !== 'admin') throw new Error('Only an admin can assign or reassign tickets.');
  const assigneeUid = safeText(assigneeObj?.uid || assigneeObj?.id, LIMITS.idMax);
  const assigneeName = safeText(assigneeObj?.name, LIMITS.nameMax);
  const assigneeEmployeeId = safeText(assigneeObj?.employeeId, LIMITS.employeeIdMax).toUpperCase();
  if (!assigneeUid || !assigneeName || !assigneeEmployeeId) {
    throw new Error('Select an active employee to assign this ticket.');
  }

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'maintenanceTickets', ticketId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Ticket not found.');
      const current = snap.data();

      const isReassign = Boolean(current.assigneeUid && current.assigneeUid !== assigneeUid);
      const nextStatus = current.status === 'open' || current.status === 'closed' ? 'assigned' : current.status;
      const cleanNote = safeText(note, LIMITS.historyNoteMax);
      const nextNoteCount = cleanNote ? (current.noteCount || 0) + 1 : current.noteCount || 0;
      const a = actorFields(actor);

      tx.update(ref, {
        assigneeUid,
        assigneeName,
        assigneeEmployeeId,
        status: nextStatus,
        noteCount: nextNoteCount,
        closedAt: null,
        updatedAt: serverTimestamp(),
        updatedByUid: a.uid,
        updatedByName: a.name,
      });

      const historyAction = isReassign ? 'reassigned' : current.status === 'closed' ? 'reopened' : 'assigned';
      const defaultMsg = isReassign
        ? `Reassigned from ${current.assigneeName || 'unassigned'} to ${assigneeName} (${assigneeEmployeeId}).`
        : `Assigned to ${assigneeName} (${assigneeEmployeeId}).`;

      tx.set(
        doc(db, 'maintenanceTickets', ticketId, 'history', makeId('his')),
        historyPayload(actor, historyAction, current.status, nextStatus, cleanNote ? `${defaultMsg} ${cleanNote}` : defaultMsg)
      );

      if (assigneeUid !== actor.uid) {
        tx.set(
          doc(db, 'notifications', makeId('ntf')),
          notificationPayload({
            recipientUid: assigneeUid,
            type: isReassign ? 'ticket_reassigned' : 'ticket_assigned',
            itemType: 'ticket',
            itemId: ticketId,
            itemNumber: current.ticketNumber,
            title: isReassign ? `Ticket reassigned · ${current.ticketNumber}` : `Ticket assigned · ${current.ticketNumber}`,
            message: `${a.name} assigned "${current.title}" (${current.storeName}) to you.`,
            actor,
          })
        );
      }

      tx.set(
        doc(db, 'auditLogs', makeId('log')),
        adminAuditPayload(actor, 'assign', 'maintenanceTickets', ticketId, current.storeId, `${current.ticketNumber}: ${defaultMsg}`)
      );
    });
  } catch (err) {
    rethrowTransactionError(err, OperationType.UPDATE, `maintenanceTickets/${ticketId}`);
  }
}

export async function updateTicketProgress(actor, ticketId, { nextStatus = '', note = '', priority = '' } = {}) {
  ensureOnline();
  const { db } = getFirebase();
  const cleanNote = safeText(note, LIMITS.historyNoteMax);
  const isAdmin = actor.role === 'admin';

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'maintenanceTickets', ticketId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Ticket not found.');
      const current = snap.data();

      const adminDirSnap = !isAdmin ? await tx.get(doc(db, 'config', 'adminDirectory')) : null;
      const targetStatus = nextStatus || current.status;
      const statusChanged = targetStatus !== current.status;
      const priorityChanged = isAdmin && priority && priority !== current.priority;

      if (!statusChanged && !cleanNote && !priorityChanged) {
        throw new Error('Add a progress note or choose a status change before saving.');
      }

      if (isAdmin) {
        const allowed = ALLOWED_ADMIN_TICKET_TRANSITIONS[current.status] || [];
        if (statusChanged && !allowed.includes(targetStatus)) {
          throw new Error(`Cannot move ticket from ${statusLabel(current.status)} to ${statusLabel(targetStatus)}.`);
        }
        if (['assigned', 'in_progress', 'done'].includes(targetStatus) && !current.assigneeUid) {
          throw new Error('Assign an employee before moving to this status.');
        }
      } else {
        if (current.assigneeUid !== actor.uid) {
          throw new Error('Only the assigned employee or an admin can update this ticket.');
        }
        if (current.status === 'closed') {
          throw new Error('Closed tickets can only be reopened by an admin.');
        }
        if (statusChanged) {
          const allowed = ALLOWED_ASSIGNEE_TRANSITIONS[current.status] || [];
          if (!allowed.includes(targetStatus)) {
            throw new Error(`You can only move this ticket to ${allowed.map(statusLabel).join(' or ')}.`);
          }
        }
      }

      const a = actorFields(actor);
      const nextNoteCount = cleanNote ? (current.noteCount || 0) + 1 : current.noteCount || 0;
      const updates = {
        noteCount: nextNoteCount,
        updatedAt: serverTimestamp(),
        updatedByUid: a.uid,
        updatedByName: a.name,
      };

      if (isAdmin) {
        if (statusChanged) {
          updates.status = targetStatus;
          updates.closedAt = targetStatus === 'closed' ? serverTimestamp() : null;
          if (targetStatus === 'open') {
            updates.assigneeUid = '';
            updates.assigneeName = '';
            updates.assigneeEmployeeId = '';
          }
        }
        if (priorityChanged) {
          if (!PRIORITIES.some((p) => p.value === priority)) throw new Error('Invalid priority.');
          updates.priority = priority;
        }
      } else if (statusChanged) {
        updates.status = targetStatus;
      }

      tx.update(ref, updates);

      let historyAction = 'note';
      if (statusChanged) {
        if (targetStatus === 'closed') historyAction = 'closed';
        else if (current.status === 'closed') historyAction = 'reopened';
        else historyAction = 'status_changed';
      } else if (priorityChanged && !cleanNote) {
        historyAction = 'updated';
      }

      const historyText = cleanNote
        || (statusChanged
          ? `Status changed from ${statusLabel(current.status)} to ${statusLabel(targetStatus)}.`
          : `Priority updated to ${priority}.`);

      tx.set(
        doc(db, 'maintenanceTickets', ticketId, 'history', makeId('his')),
        historyPayload(actor, historyAction, current.status, targetStatus, historyText)
      );

      if (!isAdmin) {
        const adminUids = adminDirSnap?.exists()
          ? (adminDirSnap.data()?.adminUids || []).filter((uid) => ID_REGEX.test(uid))
          : [];
        const notifType = statusChanged && targetStatus === 'done' ? 'ticket_done' : 'ticket_note';
        const notifTitle = notifType === 'ticket_done'
          ? `Ticket Done · ${current.ticketNumber}`
          : `Ticket note · ${current.ticketNumber}`;
        const notifMessage = notifType === 'ticket_done'
          ? `${a.name} marked "${current.title}" (${current.storeName}) as Done.`
          : `${a.name} updated "${current.title}": ${cleanNote.slice(0, 120)}`;

        for (const recipientUid of adminUids.slice(0, 15)) {
          tx.set(
            doc(db, 'notifications', makeId('ntf')),
            notificationPayload({
              recipientUid,
              type: notifType,
              itemType: 'ticket',
              itemId: ticketId,
              itemNumber: current.ticketNumber,
              title: notifTitle,
              message: notifMessage,
              actor,
            })
          );
        }
      } else {
        // Notify assignee when admin reopens a closed ticket or adds an update note
        if (
          updates.assigneeUid !== '' &&
          current.assigneeUid &&
          current.assigneeUid !== actor.uid &&
          (current.status === 'closed' || cleanNote)
        ) {
          tx.set(
            doc(db, 'notifications', makeId('ntf')),
            notificationPayload({
              recipientUid: current.assigneeUid,
              type: current.status === 'closed' ? 'ticket_reassigned' : 'ticket_note',
              itemType: 'ticket',
              itemId: ticketId,
              itemNumber: current.ticketNumber,
              title: current.status === 'closed'
                ? `Ticket reopened · ${current.ticketNumber}`
                : `Admin note · ${current.ticketNumber}`,
              message: cleanNote
                ? `${a.name}: ${cleanNote.slice(0, 140)}`
                : `${a.name} reopened "${current.title}" (${current.storeName}).`,
              actor,
            })
          );
        }

        tx.set(
          doc(db, 'auditLogs', makeId('log')),
          adminAuditPayload(
            actor,
            statusChanged ? 'status_change' : 'update',
            'maintenanceTickets',
            ticketId,
            current.storeId,
            `${current.ticketNumber}: ${historyText}`
          )
        );
      }
    });
  } catch (err) {
    rethrowTransactionError(err, OperationType.UPDATE, `maintenanceTickets/${ticketId}`);
  }
}

// ---------------------------------------------------------------------------
// Task Mutations (Admin assigns to any active employee; cross-store safe)
// ---------------------------------------------------------------------------
export async function createTask(actor, storeObj, assigneeObj, payload) {
  ensureOnline();
  const { db } = getFirebase();
  if (actor.role !== 'admin') throw new Error('Only an admin can assign tasks.');

  const storeId = safeText(storeObj?.storeId || storeObj?.id, LIMITS.idMax);
  const storeName = safeText(storeObj?.name, LIMITS.storeNameMax);
  const assigneeUid = safeText(assigneeObj?.uid || assigneeObj?.id, LIMITS.idMax);
  const assigneeName = safeText(assigneeObj?.name, LIMITS.nameMax);
  const assigneeEmployeeId = safeText(assigneeObj?.employeeId, LIMITS.employeeIdMax).toUpperCase();
  const title = safeText(payload.title, LIMITS.titleMax);
  const description = safeText(payload.description || '', LIMITS.descriptionMax);
  const priority = payload.priority;
  const dueDate = safeText(payload.dueDate, 10);

  if (!storeId || !storeName) throw new Error('Select a valid store.');
  if (!assigneeUid || !assigneeName || !assigneeEmployeeId) throw new Error('Select an active employee.');
  if (title.length < 2) throw new Error('Task title must be at least 2 characters.');
  if (!PRIORITIES.some((p) => p.value === priority)) throw new Error('Select a valid priority.');
  if (!ISO_DATE_REGEX.test(dueDate)) throw new Error('Select a valid due date (YYYY-MM-DD).');

  const taskId = makeId('tsk');
  const taskNumber = makeItemNumber('TSK');
  const a = actorFields(actor);

  try {
    await runTransaction(db, async (tx) => {
      const now = serverTimestamp();
      tx.set(doc(db, 'tasks', taskId), {
        taskNumber,
        storeId,
        storeName,
        title,
        description,
        priority,
        dueDate,
        status: 'assigned',
        createdByUid: a.uid,
        createdByName: a.name,
        createdByEmployeeId: a.employeeId,
        assigneeUid,
        assigneeName,
        assigneeEmployeeId,
        noteCount: 0,
        createdAt: now,
        updatedAt: now,
        updatedByUid: a.uid,
        updatedByName: a.name,
        closedAt: null,
      });

      tx.set(
        doc(db, 'tasks', taskId, 'history', makeId('his')),
        historyPayload(actor, 'assigned', '', 'assigned', `Task assigned to ${assigneeName} (${assigneeEmployeeId}), due ${dueDate}.`)
      );

      if (assigneeUid !== actor.uid) {
        tx.set(
          doc(db, 'notifications', makeId('ntf')),
          notificationPayload({
            recipientUid: assigneeUid,
            type: 'task_assigned',
            itemType: 'task',
            itemId: taskId,
            itemNumber: taskNumber,
            title: `New task · ${taskNumber}`,
            message: `${a.name} assigned "${title}" at ${storeName} (due ${dueDate}).`,
            actor,
          })
        );
      }

      tx.set(
        doc(db, 'auditLogs', makeId('log')),
        adminAuditPayload(actor, 'create', 'tasks', taskId, storeId, `Assigned task ${taskNumber} "${title}" to ${assigneeName} (${assigneeEmployeeId}).`)
      );
    });
    return { id: taskId, taskNumber };
  } catch (err) {
    rethrowTransactionError(err, OperationType.CREATE, `tasks/${taskId}`);
  }
}

export async function updateTaskProgress(actor, taskId, { nextStatus = '', note = '', assigneeObj = null, priority = '', dueDate = '' } = {}) {
  ensureOnline();
  const { db } = getFirebase();
  const cleanNote = safeText(note, LIMITS.historyNoteMax);
  const isAdmin = actor.role === 'admin';

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'tasks', taskId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Task not found.');
      const current = snap.data();

      const adminDirSnap = !isAdmin ? await tx.get(doc(db, 'config', 'adminDirectory')) : null;
      const targetStatus = nextStatus || current.status;
      const statusChanged = targetStatus !== current.status;
      const reassignUid = isAdmin && assigneeObj ? safeText(assigneeObj.uid || assigneeObj.id, LIMITS.idMax) : '';
      const reassigned = Boolean(reassignUid && reassignUid !== current.assigneeUid);
      const priorityChanged = isAdmin && priority && priority !== current.priority;
      const dueDateChanged = isAdmin && dueDate && dueDate !== current.dueDate;

      if (!statusChanged && !cleanNote && !reassigned && !priorityChanged && !dueDateChanged) {
        throw new Error('Add a progress note or choose an update before saving.');
      }

      if (isAdmin) {
        const allowed = ALLOWED_ADMIN_TASK_TRANSITIONS[current.status] || [];
        if (statusChanged && !allowed.includes(targetStatus)) {
          throw new Error(`Cannot move task from ${statusLabel(current.status)} to ${statusLabel(targetStatus)}.`);
        }
      } else {
        if (current.assigneeUid !== actor.uid) {
          throw new Error('Only the assigned employee or an admin can update this task.');
        }
        if (current.status === 'closed') {
          throw new Error('Closed tasks can only be reopened by an admin.');
        }
        if (statusChanged) {
          const allowed = ALLOWED_ASSIGNEE_TRANSITIONS[current.status] || [];
          if (!allowed.includes(targetStatus)) {
            throw new Error(`You can only move this task to ${allowed.map(statusLabel).join(' or ')}.`);
          }
        }
      }

      const a = actorFields(actor);
      const nextNoteCount = cleanNote ? (current.noteCount || 0) + 1 : current.noteCount || 0;
      const updates = {
        noteCount: nextNoteCount,
        updatedAt: serverTimestamp(),
        updatedByUid: a.uid,
        updatedByName: a.name,
      };

      if (isAdmin) {
        if (statusChanged) {
          updates.status = targetStatus;
          updates.closedAt = targetStatus === 'closed' ? serverTimestamp() : null;
        }
        if (reassigned) {
          updates.assigneeUid = reassignUid;
          updates.assigneeName = safeText(assigneeObj.name, LIMITS.nameMax);
          updates.assigneeEmployeeId = safeText(assigneeObj.employeeId, LIMITS.employeeIdMax).toUpperCase();
        }
        if (priorityChanged) {
          if (!PRIORITIES.some((p) => p.value === priority)) throw new Error('Invalid priority.');
          updates.priority = priority;
        }
        if (dueDateChanged) {
          if (!ISO_DATE_REGEX.test(dueDate)) throw new Error('Invalid due date.');
          updates.dueDate = dueDate;
        }
      } else if (statusChanged) {
        updates.status = targetStatus;
      }

      tx.update(ref, updates);

      let historyAction = 'note';
      if (reassigned) historyAction = 'reassigned';
      else if (statusChanged) {
        if (targetStatus === 'closed') historyAction = 'closed';
        else if (current.status === 'closed') historyAction = 'reopened';
        else historyAction = 'status_changed';
      } else if ((priorityChanged || dueDateChanged) && !cleanNote) {
        historyAction = 'updated';
      }

      const parts = [];
      if (reassigned) parts.push(`Reassigned to ${updates.assigneeName} (${updates.assigneeEmployeeId}).`);
      if (statusChanged) parts.push(`Status: ${statusLabel(current.status)} → ${statusLabel(targetStatus)}.`);
      if (priorityChanged) parts.push(`Priority: ${priority}.`);
      if (dueDateChanged) parts.push(`Due date: ${dueDate}.`);
      if (cleanNote) parts.push(cleanNote);
      const historyText = parts.join(' ');

      tx.set(
        doc(db, 'tasks', taskId, 'history', makeId('his')),
        historyPayload(actor, historyAction, current.status, targetStatus, historyText)
      );

      if (!isAdmin) {
        const adminUids = adminDirSnap?.exists()
          ? (adminDirSnap.data()?.adminUids || []).filter((uid) => ID_REGEX.test(uid))
          : [];
        const notifType = statusChanged && targetStatus === 'done' ? 'task_done' : 'task_note';
        const notifTitle = notifType === 'task_done'
          ? `Task Done · ${current.taskNumber}`
          : `Task note · ${current.taskNumber}`;
        const notifMessage = notifType === 'task_done'
          ? `${a.name} marked "${current.title}" (${current.storeName}) as Done.`
          : `${a.name} updated "${current.title}": ${cleanNote.slice(0, 120)}`;

        for (const recipientUid of adminUids.slice(0, 15)) {
          tx.set(
            doc(db, 'notifications', makeId('ntf')),
            notificationPayload({
              recipientUid,
              type: notifType,
              itemType: 'task',
              itemId: taskId,
              itemNumber: current.taskNumber,
              title: notifTitle,
              message: notifMessage,
              actor,
            })
          );
        }
      } else {
        if (reassigned && reassignUid !== actor.uid) {
          tx.set(
            doc(db, 'notifications', makeId('ntf')),
            notificationPayload({
              recipientUid: reassignUid,
              type: 'task_reassigned',
              itemType: 'task',
              itemId: taskId,
              itemNumber: current.taskNumber,
              title: `Task reassigned · ${current.taskNumber}`,
              message: `${a.name} reassigned "${current.title}" (${current.storeName}) to you.`,
              actor,
            })
          );
        } else if (
          current.assigneeUid &&
          current.assigneeUid !== actor.uid &&
          (current.status === 'closed' || cleanNote)
        ) {
          tx.set(
            doc(db, 'notifications', makeId('ntf')),
            notificationPayload({
              recipientUid: current.assigneeUid,
              type: current.status === 'closed' ? 'task_reassigned' : 'task_note',
              itemType: 'task',
              itemId: taskId,
              itemNumber: current.taskNumber,
              title: current.status === 'closed'
                ? `Task reopened · ${current.taskNumber}`
                : `Admin note · ${current.taskNumber}`,
              message: cleanNote
                ? `${a.name}: ${cleanNote.slice(0, 140)}`
                : `${a.name} reopened "${current.title}" (${current.storeName}).`,
              actor,
            })
          );
        }

        tx.set(
          doc(db, 'auditLogs', makeId('log')),
          adminAuditPayload(
            actor,
            reassigned ? 'assign' : statusChanged ? 'status_change' : 'update',
            'tasks',
            taskId,
            current.storeId,
            `${current.taskNumber}: ${historyText}`
          )
        );
      }
    });
  } catch (err) {
    rethrowTransactionError(err, OperationType.UPDATE, `tasks/${taskId}`);
  }
}
