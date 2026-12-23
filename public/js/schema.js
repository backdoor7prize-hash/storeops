// Single source of truth synchronized verbatim with firebase-blueprint.json and firestore.rules

export const ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
export const EMPLOYEE_ID_REGEX = /^[A-Z0-9_\-]+$/;
export const SKU_REGEX = /^[A-Za-z0-9_\-.]+$/;
export const ISO_DATE_REGEX = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
export const EMAIL_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export const LIMITS = {
  idMax: 128,
  employeeIdMin: 2,
  employeeIdMax: 24,
  emailMax: 120,
  nameMax: 80,
  jobRoleMax: 60,
  storeNameMax: 100,
  addressMin: 3,
  addressMax: 240,
  itemMax: 120,
  skuMax: 64,
  noteMax: 500,
  summaryMax: 300,
  maxAssignedStores: 25,
  maxNumericValue: 10000000,
  pageSize: 20,
  // Phase 2 limits
  titleMax: 120,
  descriptionMax: 1200,
  historyNoteMax: 600,
  notificationTitleMax: 120,
  notificationMsgMax: 240,
};

export const STORE_TYPES = [
  { value: 'grocery', label: 'Grocery store' },
  { value: 'gas_station', label: 'Gas station' },
  { value: 'combined', label: 'Grocery + gas station' },
];

export const INVENTORY_UNITS = [
  { value: 'each', label: 'Each' },
  { value: 'case', label: 'Case' },
  { value: 'box', label: 'Box' },
  { value: 'lb', label: 'lb' },
  { value: 'oz', label: 'oz' },
  { value: 'gal', label: 'gal' },
  { value: 'pack', label: 'Pack' },
  { value: 'pallet', label: 'Pallet' },
];

export const EXPENSE_CATEGORIES = [
  { value: 'fuel_supply', label: 'Fuel supply' },
  { value: 'inventory_restock', label: 'Inventory restock' },
  { value: 'utilities', label: 'Utilities' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'payroll', label: 'Payroll' },
  { value: 'supplies', label: 'Supplies' },
  { value: 'vendor', label: 'Vendor invoice' },
  { value: 'other', label: 'Other' },
];

export const PERMISSION_DEFINITIONS = [
  { key: 'viewInventory', label: 'View inventory', description: 'Browse stock levels for assigned stores' },
  { key: 'addInventory', label: 'Add inventory', description: 'Log new items into assigned stores' },
  { key: 'editInventory', label: 'Edit inventory', description: 'Adjust quantities, units, SKUs, and expiry dates' },
  { key: 'viewExpenses', label: 'View expenses', description: 'Read USD expense entries for assigned stores' },
  { key: 'addExpenses', label: 'Add expenses', description: 'Record new expenses for assigned stores' },
  { key: 'viewStaff', label: 'View staff', description: 'View coworker directory for assigned stores (no emails or permissions)' },
  { key: 'raiseTickets', label: 'Raise tickets', description: 'Submit maintenance tickets for assigned stores' },
  { key: 'viewStoreTickets', label: 'View store tickets', description: 'Read all maintenance tickets for assigned stores' },
];

export function emptyPermissions() {
  return {
    viewInventory: false,
    addInventory: false,
    editInventory: false,
    viewExpenses: false,
    addExpenses: false,
    viewStaff: false,
    raiseTickets: false,
    viewStoreTickets: false,
  };
}

export function adminPermissions() {
  return {
    viewInventory: true,
    addInventory: true,
    editInventory: true,
    viewExpenses: true,
    addExpenses: true,
    viewStaff: true,
    raiseTickets: true,
    viewStoreTickets: true,
  };
}

export function storeTypeLabel(val) {
  return STORE_TYPES.find((t) => t.value === val)?.label || val;
}

export function expenseCategoryLabel(val) {
  return EXPENSE_CATEGORIES.find((c) => c.value === val)?.label || val;
}

export function safeText(val, maxLen) {
  return String(val ?? '').trim().slice(0, maxLen);
}

export function formatUsd(amount) {
  const num = Number(amount || 0);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function currentMonthPrefix() {
  return todayIso().slice(0, 7);
}

export function daysUntilDate(isoDate) {
  if (!isoDate || !ISO_DATE_REGEX.test(isoDate)) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const [y, m, d] = isoDate.split('-').map(Number);
  const targetUtc = Date.UTC(y, m - 1, d);
  return Math.round((targetUtc - todayUtc) / 86400000);
}

export function formatTimestamp(ts) {
  if (!ts) return 'Just now';
  const date = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

// ---------------------------------------------------------------------------
// Phase 2 Constants & Helpers (Tickets, Tasks, History, Notifications)
// ---------------------------------------------------------------------------
export const TICKET_CATEGORIES = [
  { value: 'electrical', label: 'Electrical' },
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'refrigeration', label: 'Refrigeration' },
  { value: 'fuel_pump', label: 'Fuel pump' },
  { value: 'hvac', label: 'HVAC' },
  { value: 'pos_it', label: 'POS / IT' },
  { value: 'building', label: 'Building' },
  { value: 'safety', label: 'Safety' },
  { value: 'other', label: 'Other' },
];

export const PRIORITIES = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

export const TICKET_STATUSES = [
  { value: 'open', label: 'Open' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
  { value: 'closed', label: 'Closed' },
];

export const TASK_STATUSES = [
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
  { value: 'closed', label: 'Closed' },
];

export const ALLOWED_ADMIN_TICKET_TRANSITIONS = {
  open: ['assigned'],
  assigned: ['open', 'in_progress', 'done'],
  in_progress: ['assigned', 'done'],
  done: ['assigned', 'in_progress', 'closed'],
  closed: ['open', 'assigned'],
};

export const ALLOWED_ADMIN_TASK_TRANSITIONS = {
  assigned: ['in_progress', 'done'],
  in_progress: ['assigned', 'done'],
  done: ['assigned', 'in_progress', 'closed'],
  closed: ['assigned'],
};

export const ALLOWED_ASSIGNEE_TRANSITIONS = {
  assigned: ['in_progress', 'done'],
  in_progress: ['done'],
  done: ['in_progress'],
};

export function ticketCategoryLabel(val) {
  return TICKET_CATEGORIES.find((c) => c.value === val)?.label || val;
}

export function priorityLabel(val) {
  return PRIORITIES.find((p) => p.value === val)?.label || val;
}

export function statusLabel(val) {
  return TICKET_STATUSES.find((s) => s.value === val)?.label || val;
}

export function statusClass(val) {
  if (val === 'done' || val === 'closed') return 'status-active';
  if (val === 'in_progress' || val === 'assigned') return 'status-info';
  return 'status-warn';
}

export function priorityClass(val) {
  if (val === 'urgent') return 'status-inactive';
  if (val === 'high') return 'status-warn';
  if (val === 'medium') return 'status-info';
  return 'status-muted';
}

export function isOverdueTask(task) {
  if (!task || !task.dueDate) return false;
  if (task.status === 'done' || task.status === 'closed') return false;
  const days = daysUntilDate(task.dueDate);
  return days !== null && days < 0;
}

/**
 * Reserved Phase 3 Architecture Notes (NOT built or queried yet;
 * locked deny-all in firestore.rules):
 * - /excessRequests/{requestId} (NEVER contains sourceStoreId)
 * - /excessRequests/{requestId}/adminRouting/source (admin-only sourceStoreId isolation)
 */
