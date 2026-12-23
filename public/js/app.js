import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import { initFirebase, getFirebase } from './firebase.js';
import {
  checkBootstrapInitialized,
  claimFirstAdmin,
  fetchUserProfile,
  ensureOwnerGoogleProfile,
  listStores,
  createStore,
  updateStore,
  setStoreActive,
  listUsersForAdmin,
  listStaffDirectoryForEmployee,
  createEmployee,
  updateEmployee,
  setEmployeeActive,
  listInventory,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
  listExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  listAuditLogs,
  computeAdminMetrics,
} from './data.js';
import {
  LIMITS,
  STORE_TYPES,
  INVENTORY_UNITS,
  EXPENSE_CATEGORIES,
  PERMISSION_DEFINITIONS,
  TICKET_CATEGORIES,
  PRIORITIES,
  TICKET_STATUSES,
  TASK_STATUSES,
  ALLOWED_ADMIN_TICKET_TRANSITIONS,
  ALLOWED_ADMIN_TASK_TRANSITIONS,
  ALLOWED_ASSIGNEE_TRANSITIONS,
  emptyPermissions,
  storeTypeLabel,
  expenseCategoryLabel,
  ticketCategoryLabel,
  priorityLabel,
  priorityClass,
  statusLabel,
  statusClass,
  isOverdueTask,
  formatUsd,
  todayIso,
  currentMonthPrefix,
  daysUntilDate,
  formatTimestamp,
} from './schema.js';
import {
  syncAdminDirectory,
  listActiveStaffForAssign,
  subscribeNotifications,
  markNotificationRead,
  subscribeTickets,
  subscribeTasks,
  subscribeItemHistory,
  getTicketById,
  getTaskById,
  createTicket,
  assignOrReassignTicket,
  updateTicketProgress,
  createTask,
  updateTaskProgress,
} from './phase2.js';
import {
  normalizeEmployeeId,
  employeeIdToEmail,
  validateEmployeeId,
  formatAuthError,
} from './auth-utils.js';
import {
  el,
  clearNode,
  icon,
  showToast,
  openModal,
  openConfirmModal,
  closeModal,
  renderSkeleton,
  renderEmptyState,
  renderErrorState,
  renderPaginationBar,
} from './ui.js';
import {
  initPWA,
  canPromptInstall,
  isIOSDevice,
  isRunningStandalone,
  subscribePWA,
  triggerInstallPrompt,
} from './pwa.js';

const rootEl = document.getElementById('app');

const state = {
  authReady: false,
  bootstrapInitialized: true,
  firebaseUser: null,
  profile: null,
  capabilities: null,
  currentView: 'dashboard',
  stores: [],
  users: [],
  inventory: [],
  expenses: [],
  auditLogs: [],
  loading: false,
  error: null,
  // Filters & pagination (20 per page across all tables)
  storeSearch: '',
  storePage: 1,
  storeStatusFilter: 'all',
  invSearch: '',
  invStoreFilter: '',
  invExpiryFilter: 'all',
  invPage: 1,
  expSearch: '',
  expStoreFilter: '',
  expMonthFilter: currentMonthPrefix(),
  expPage: 1,
  staffSearch: '',
  staffStatusFilter: 'all',
  staffPage: 1,
  auditSearch: '',
  auditColFilter: 'all',
  auditPage: 1,
  // Phase 2 live state
  notifications: [],
  tickets: [],
  tasks: [],
  assignableStaff: [],
  tktSearch: '',
  tktStoreFilter: '',
  tktStatusFilter: 'all',
  tktPriorityFilter: 'all',
  tktAssigneeFilter: 'all',
  tktPage: 1,
  tskSearch: '',
  tskStoreFilter: '',
  tskStatusFilter: 'all',
  tskPriorityFilter: 'all',
  tskAssigneeFilter: 'all',
  tskPage: 1,
  workSearch: '',
  workTypeFilter: 'all',
  workStatusFilter: 'all',
  workPriorityFilter: 'all',
  workPage: 1,
};

let skipNextAuthLoad = false;
let unsubNotifs = null;
let unsubViewListeners = [];
let unsubModalHistory = null;

function stopViewListeners() {
  for (const fn of unsubViewListeners) {
    try { fn(); } catch { /* ignore */ }
  }
  unsubViewListeners = [];
}

function stopNotifListener() {
  if (unsubNotifs) {
    try { unsubNotifs(); } catch { /* ignore */ }
    unsubNotifs = null;
  }
}

function stopModalHistoryListener() {
  if (unsubModalHistory) {
    try { unsubModalHistory(); } catch { /* ignore */ }
    unsubModalHistory = null;
  }
}

function startNotificationsListener() {
  stopNotifListener();
  if (!state.profile || state.profile.active !== true) return;
  unsubNotifs = subscribeNotifications(
    state.profile.uid,
    (items) => {
      state.notifications = items;
      updateBellBadgeInPlace();
    },
    (err) => {
      console.warn('Notification subscription error:', err?.message || err);
    }
  );
  if (isAdmin()) {
    syncAdminDirectory().catch(() => {});
  }
}

function unreadNotifCount() {
  return state.notifications.filter((n) => !n.read).length;
}

function updateBellBadgeInPlace() {
  const badge = document.getElementById('notif-bell-count');
  const btn = document.getElementById('notif-bell-btn');
  const count = unreadNotifCount();
  if (badge) {
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
  }
  if (btn) {
    btn.setAttribute('aria-label', count > 0 ? `Notifications (${count} unread)` : 'Notifications');
  }
}

function isAdmin() {
  return state.profile?.role === 'admin' && state.profile?.active === true;
}

function hasPerm(key) {
  if (isAdmin()) return true;
  return state.profile?.active === true && Boolean(state.profile?.permissions?.[key]);
}

function storeNameById(storeId, fallbackName = '') {
  const s = state.stores.find((item) => (item.storeId || item.id) === storeId);
  return s ? s.name : fallbackName || storeId || 'Unassigned';
}

function availableNavItems() {
  const items = [{ id: 'dashboard', label: 'Dashboard', icon: 'dashboard' }];
  if (isAdmin()) {
    items.push({ id: 'tickets', label: 'Tickets', icon: 'tickets' });
    items.push({ id: 'tasks', label: 'Tasks', icon: 'tasks' });
  } else {
    items.push({ id: 'myWork', label: 'My Work', icon: 'myWork' });
    items.push({ id: 'tickets', label: 'Tickets', icon: 'tickets' });
  }
  items.push({ id: 'stores', label: 'Stores', icon: 'stores' });
  if (hasPerm('viewInventory')) items.push({ id: 'inventory', label: 'Inventory', icon: 'inventory' });
  if (hasPerm('viewExpenses')) items.push({ id: 'expenses', label: 'Expenses', icon: 'expenses' });
  if (isAdmin() || hasPerm('viewStaff')) items.push({ id: 'staff', label: 'Staff', icon: 'staff' });
  if (isAdmin()) items.push({ id: 'audit', label: 'Audit Logs', icon: 'audit' });
  items.push({ id: 'account', label: 'Account', icon: 'account' });
  return items;
}

function navigateTo(viewId) {
  stopViewListeners();
  const allowed = availableNavItems().map((n) => n.id);
  state.currentView = allowed.includes(viewId) ? viewId : 'dashboard';
  renderApp();
  loadCurrentViewData();
}

function renderInstallActionButton(darkSurface = false) {
  if (isRunningStandalone()) return null;
  if (canPromptInstall()) {
    return el('button', {
      type: 'button',
      className: darkSurface ? 'btn btn-dark-ghost btn-sm' : 'btn btn-secondary btn-sm',
      onClick: async () => {
        const installed = await triggerInstallPrompt();
        if (installed) showToast('StoreOps installed to your home screen.', 'ok');
      },
    }, [icon('download'), el('span', { text: 'Install App' })]);
  }
  if (isIOSDevice()) {
    return el('button', {
      type: 'button',
      className: darkSurface ? 'btn btn-dark-ghost btn-sm' : 'btn btn-secondary btn-sm',
      text: 'Install on iOS',
      onClick: showIOSInstallGuide,
    });
  }
  return null;
}

function showIOSInstallGuide() {
  openModal({
    title: 'Install StoreOps on iPhone or iPad',
    body: el('div', { className: 'form-stack' }, [
      el('p', { style: 'margin:0;color:var(--ink-secondary);', text: '1. Tap the Share icon in the Safari toolbar.' }),
      el('p', { style: 'margin:0;color:var(--ink-secondary);', text: '2. Scroll down and select Add to Home Screen.' }),
      el('p', { style: 'margin:0;color:var(--ink-muted);font-size:13px;', text: 'StoreOps will open full-screen and keep cached records available when offline.' }),
    ]),
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-primary', text: 'Done', onClick: closeModal }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Data Loading per View
// ---------------------------------------------------------------------------
async function loadCurrentViewData() {
  stopViewListeners();
  if (!state.profile || state.profile.active !== true) return;
  state.loading = true;
  state.error = null;
  renderMainContentOnly();

  try {
    const view = state.currentView;
    const p = state.profile;

    if (view === 'dashboard') {
      const tasks = [listStores(p)];
      if (isAdmin()) {
        tasks.push(listUsersForAdmin(), listInventory(p), listExpenses(p));
        const [stores, users, inventory, expenses] = await Promise.all(tasks);
        state.stores = stores;
        state.users = users;
        state.assignableStaff = users.filter((u) => u.active === true);
        state.inventory = inventory;
        state.expenses = expenses;
      } else {
        const [stores] = await Promise.all(tasks);
        state.stores = stores;
        const extra = [];
        if (hasPerm('viewInventory')) extra.push(listInventory(p).then((r) => { state.inventory = r; }));
        if (hasPerm('viewExpenses')) extra.push(listExpenses(p).then((r) => { state.expenses = r; }));
        await Promise.all(extra);
      }
    } else if (view === 'tickets') {
      const loads = [listStores(p)];
      if (isAdmin()) loads.push(listActiveStaffForAssign());
      const [stores, activeStaff] = await Promise.all(loads);
      state.stores = stores;
      if (isAdmin()) state.assignableStaff = activeStaff || [];
      let resolvedFirst = false;
      const unsub = subscribeTickets(
        p,
        (items) => {
          state.tickets = items;
          state.loading = false;
          state.error = null;
          if (!resolvedFirst) {
            resolvedFirst = true;
            renderMainContentOnly();
          } else if (state.currentView === 'tickets') {
            renderTicketsList();
          }
        },
        (err) => {
          state.error = err?.friendlyMessage || err?.message || 'Unable to listen for maintenance tickets.';
          state.loading = false;
          renderMainContentOnly();
        }
      );
      unsubViewListeners.push(unsub);
      return;
    } else if (view === 'tasks') {
      const loads = [listStores(p)];
      if (isAdmin()) loads.push(listActiveStaffForAssign());
      const [stores, activeStaff] = await Promise.all(loads);
      state.stores = stores;
      if (isAdmin()) state.assignableStaff = activeStaff || [];
      let resolvedFirst = false;
      const unsub = subscribeTasks(
        p,
        (items) => {
          state.tasks = items;
          state.loading = false;
          state.error = null;
          if (!resolvedFirst) {
            resolvedFirst = true;
            renderMainContentOnly();
          } else if (state.currentView === 'tasks') {
            renderTasksList();
          }
        },
        (err) => {
          state.error = err?.friendlyMessage || err?.message || 'Unable to listen for tasks.';
          state.loading = false;
          renderMainContentOnly();
        }
      );
      unsubViewListeners.push(unsub);
      return;
    } else if (view === 'myWork') {
      state.stores = await listStores(p);
      let gotTickets = false;
      let gotTasks = false;
      const finishOrRefresh = () => {
        if (gotTickets && gotTasks) {
          state.loading = false;
          state.error = null;
          if (!document.getElementById('mywork-panel')) {
            renderMainContentOnly();
          } else if (state.currentView === 'myWork') {
            renderMyWorkContent();
          }
        }
      };
      const onSubErr = (err) => {
        state.error = err?.friendlyMessage || err?.message || 'Unable to load assigned work.';
        state.loading = false;
        renderMainContentOnly();
      };
      unsubViewListeners.push(
        subscribeTickets(p, (items) => {
          state.tickets = items;
          gotTickets = true;
          finishOrRefresh();
        }, onSubErr),
        subscribeTasks(p, (items) => {
          state.tasks = items;
          gotTasks = true;
          finishOrRefresh();
        }, onSubErr)
      );
      return;
    } else if (view === 'stores') {
      state.stores = await listStores(p);
    } else if (view === 'inventory') {
      const [stores, inventory] = await Promise.all([
        listStores(p),
        listInventory(p, state.invStoreFilter),
      ]);
      state.stores = stores;
      state.inventory = inventory;
    } else if (view === 'expenses') {
      const [stores, expenses] = await Promise.all([
        listStores(p),
        listExpenses(p, state.expStoreFilter),
      ]);
      state.stores = stores;
      state.expenses = expenses;
    } else if (view === 'staff') {
      const [stores, users] = await Promise.all([
        listStores(p),
        isAdmin() ? listUsersForAdmin() : listStaffDirectoryForEmployee(p),
      ]);
      state.stores = stores;
      state.users = users;
    } else if (view === 'audit') {
      if (isAdmin()) {
        const [stores, logs] = await Promise.all([listStores(p), listAuditLogs()]);
        state.stores = stores;
        state.auditLogs = logs;
      }
    } else if (view === 'account') {
      state.stores = await listStores(p);
    }
  } catch (err) {
    state.error = err?.friendlyMessage || err?.message || 'Unable to load records from Firestore.';
  } finally {
    if (state.currentView !== 'tickets' && state.currentView !== 'tasks' && state.currentView !== 'myWork') {
      state.loading = false;
      renderMainContentOnly();
    } else if (state.error) {
      state.loading = false;
      renderMainContentOnly();
    }
  }
}

// ---------------------------------------------------------------------------
// Auth & Bootstrap Screens
// ---------------------------------------------------------------------------
function renderAuthScreen() {
  clearNode(rootEl);
  rootEl.className = '';

  const showSetup = !state.bootstrapInitialized;
  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const hintEmail = el('div', { className: 'field-hint mono', text: 'Maps to e.g. e101@storeops.local' });

  const empInput = el('input', {
    className: 'input mono',
    id: 'auth-emp-id',
    type: 'text',
    name: 'employeeId',
    placeholder: showSetup ? 'E101' : 'E101',
    autocomplete: 'username',
    required: true,
    maxLength: LIMITS.employeeIdMax,
    onInput: (e) => {
      const val = normalizeEmployeeId(e.target.value);
      const email = employeeIdToEmail(val);
      hintEmail.textContent = val ? `Auth email: ${email}` : 'Maps to e.g. e101@storeops.local';
    },
  });

  const pwInput = el('input', {
    className: 'input',
    id: 'auth-password',
    type: 'password',
    name: 'password',
    placeholder: showSetup ? 'Minimum 8 characters' : 'Enter password',
    autocomplete: showSetup ? 'new-password' : 'current-password',
    required: true,
    minLength: showSetup ? 8 : 6,
  });

  let nameInput = null;
  let roleInput = null;
  if (showSetup) {
    nameInput = el('input', {
      className: 'input',
      id: 'setup-name',
      type: 'text',
      placeholder: 'Full name',
      required: true,
      maxLength: LIMITS.nameMax,
    });
    roleInput = el('input', {
      className: 'input',
      id: 'setup-job-role',
      type: 'text',
      value: 'Owner',
      required: true,
      maxLength: LIMITS.jobRoleMax,
    });
  }

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary btn-block',
    text: showSetup ? 'Create Owner Admin Account' : 'Sign In',
  });

  const form = el('form', {
    className: 'form-stack',
    onSubmit: async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const empCheck = validateEmployeeId(empInput.value);
      if (!empCheck.ok) {
        errorBox.textContent = empCheck.error;
        errorBox.hidden = false;
        return;
      }
      const password = pwInput.value;
      if (showSetup && password.length < 8) {
        errorBox.textContent = 'Admin password must be at least 8 characters.';
        errorBox.hidden = false;
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = showSetup ? 'Initializing...' : 'Signing in...';
      try {
        const { auth } = getFirebase();
        if (showSetup) {
          skipNextAuthLoad = true;
          const cred = await createUserWithEmailAndPassword(auth, empCheck.email, password);
          await claimFirstAdmin({
            uid: cred.user.uid,
            employeeId: empCheck.id,
            email: empCheck.email,
            name: nameInput.value,
            jobRole: roleInput.value,
          });
          state.bootstrapInitialized = true;
          state.firebaseUser = cred.user;
          state.profile = await fetchUserProfile(cred.user.uid);
          skipNextAuthLoad = false;
          showToast('Owner admin account initialized. One-time setup is now permanently locked.', 'ok');
          startNotificationsListener();
          renderApp();
          loadCurrentViewData();
        } else {
          await signInWithEmailAndPassword(auth, empCheck.email, password);
        }
      } catch (err) {
        skipNextAuthLoad = false;
        errorBox.textContent = err?.friendlyMessage || formatAuthError(err);
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = showSetup ? 'Create Owner Admin Account' : 'Sign In';
      }
    },
  }, [
    showSetup
      ? el('div', { className: 'callout callout-warn' }, [
          el('strong', { text: 'One-time setup. ' }),
          el('span', { text: 'No admin exists yet. Claim the owner account now — once submitted, public setup is permanently locked by Firestore rules.' }),
        ])
      : null,
    errorBox,
    showSetup ? el('div', { className: 'field' }, [el('label', { for: 'setup-name', text: 'Owner full name' }), nameInput]) : null,
    showSetup ? el('div', { className: 'field' }, [el('label', { for: 'setup-job-role', text: 'Job role' }), roleInput]) : null,
    el('div', { className: 'field' }, [
      el('label', { for: 'auth-emp-id', text: 'Employee ID' }),
      empInput,
      hintEmail,
    ]),
    el('div', { className: 'field' }, [
      el('label', { for: 'auth-password', text: 'Password' }),
      pwInput,
    ]),
    submitBtn,
  ]);

  const installBtn = renderInstallActionButton(false);

  const googleAdminBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-block',
    text: 'Authorize Owner Admin with Google',
    onClick: async () => {
      errorBox.hidden = true;
      googleAdminBtn.disabled = true;
      googleAdminBtn.textContent = 'Authorizing...';
      try {
        const { auth } = getFirebase();
        skipNextAuthLoad = true;
        const cred = await signInWithPopup(auth, new GoogleAuthProvider());
        const profile = await ensureOwnerGoogleProfile(cred.user);
        if (!profile || profile.active !== true) {
          await signOut(auth);
          skipNextAuthLoad = false;
          errorBox.textContent = 'This Google account is not authorized as an active StoreOps admin.';
          errorBox.hidden = false;
          googleAdminBtn.disabled = false;
          googleAdminBtn.textContent = 'Authorize Owner Admin with Google';
          return;
        }
        state.bootstrapInitialized = true;
        state.firebaseUser = cred.user;
        state.profile = profile;
        state.authReady = true;
        state.currentView = 'dashboard';
        skipNextAuthLoad = false;
        showToast('Owner admin authorized.', 'ok');
        startNotificationsListener();
        renderApp();
        loadCurrentViewData();
      } catch (err) {
        skipNextAuthLoad = false;
        const { auth } = getFirebase();
        if (auth.currentUser && err?.code === 'permission-denied') {
          await signOut(auth).catch(() => {});
          errorBox.textContent = 'Access denied. Only the authorized owner Google account can bootstrap admin access.';
        } else {
          errorBox.textContent = err?.friendlyMessage || formatAuthError(err);
        }
        errorBox.hidden = false;
        googleAdminBtn.disabled = false;
        googleAdminBtn.textContent = 'Authorize Owner Admin with Google';
      }
    },
  });

  const page = el('div', { className: 'auth-page' }, [
    el('aside', { className: 'auth-hero' }, [
      el('div', { className: 'brand-wordmark' }, [
        el('img', { src: '/icon.svg', alt: 'StoreOps' }),
        el('span', { text: 'StoreOps' }),
      ]),
      el('div', {}, [
        el('h1', { text: 'Operations across every store.' }),
        el('p', {
          text: 'Inventory tracking, 30-day expiry alerts, USD expense logs, and role-scoped staff access for grocery stores and gas stations.',
        }),
      ]),
      el('ul', { className: 'auth-hero-list' }, [
        el('li', { text: 'Firestore security rules enforce admin, store assignment, and active status.' }),
        el('li', { text: 'Offline persistence keeps store records readable when connections drop.' }),
        el('li', { text: 'Append-only audit trail records who created or updated each entry.' }),
      ]),
    ]),
    el('main', { className: 'auth-panel' }, [
      el('div', { className: 'auth-card' }, [
        el('div', { className: 'auth-card-brand' }, [
          el('div', { className: 'brand-wordmark' }, [
            el('img', { src: '/icon.svg', alt: 'StoreOps' }),
            el('span', { text: 'StoreOps' }),
          ]),
          installBtn,
        ]),
        el('h2', { text: showSetup ? 'First-time admin setup' : 'Sign in' }),
        el('p', {
          className: 'auth-subtitle',
          text: showSetup
            ? 'Authorize the owner account now with Google or Employee ID + password. No public sign-up is available afterward.'
            : 'Enter your assigned Employee ID and password, or authorize as the owner admin with Google.',
        }),
        googleAdminBtn,
        el('div', {
          style: 'display:flex;align-items:center;gap:10px;margin:16px 0;color:var(--ink-muted);font-size:12px;',
        }, [
          el('div', { style: 'flex:1;height:1px;background:var(--border);' }),
          el('span', { text: 'or Employee ID' }),
          el('div', { style: 'flex:1;height:1px;background:var(--border);' }),
        ]),
        form,
        el('p', {
          className: 'auth-note',
          text: 'Google authorization is restricted by Firestore security rules to the verified owner account only. Employee ID sign-in requires Email/Password enabled in Firebase Authentication.',
        }),
      ]),
    ]),
  ]);

  rootEl.appendChild(page);
}

function renderInactiveScreen(message) {
  clearNode(rootEl);
  rootEl.className = 'app-boot';
  rootEl.appendChild(
    el('div', { className: 'auth-card' }, [
      el('div', { className: 'auth-card-brand' }, [
        el('div', { className: 'brand-wordmark' }, [
          el('img', { src: '/icon.svg', alt: 'StoreOps' }),
          el('span', { text: 'StoreOps' }),
        ]),
      ]),
      el('h2', { text: 'Access unavailable' }),
      el('p', { className: 'auth-subtitle', text: message }),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-block',
        text: 'Sign Out',
        onClick: async () => {
          const { auth } = getFirebase();
          await signOut(auth);
        },
      }),
    ])
  );
}

// ---------------------------------------------------------------------------
// Authenticated App Shell
// ---------------------------------------------------------------------------
function viewMeta(viewId) {
  switch (viewId) {
    case 'dashboard': return {
      title: 'Dashboard',
      cta: isAdmin() ? { label: 'Assign Task', onClick: () => openAssignTaskModal() } : null,
    };
    case 'tickets': return {
      title: 'Maintenance Tickets',
      cta: isAdmin() || hasPerm('raiseTickets')
        ? { label: 'New Ticket', onClick: () => openNewTicketModal() }
        : null,
    };
    case 'tasks': return {
      title: 'Tasks',
      cta: isAdmin() ? { label: 'Assign Task', onClick: () => openAssignTaskModal() } : null,
    };
    case 'myWork': return { title: 'My Work', cta: null };
    case 'stores': return {
      title: 'Stores',
      cta: isAdmin() ? { label: 'Add Store', onClick: () => openStoreFormModal(null) } : null,
    };
    case 'inventory': return {
      title: 'Inventory',
      cta: hasPerm('addInventory') ? { label: 'Add Item', onClick: () => openInventoryFormModal(null) } : null,
    };
    case 'expenses': return {
      title: 'Expenses',
      cta: hasPerm('addExpenses') ? { label: 'Log Expense', onClick: () => openExpenseFormModal(null) } : null,
    };
    case 'staff': return {
      title: 'Staff',
      cta: isAdmin() ? { label: 'Add Employee', onClick: () => openEmployeeFormModal(null) } : null,
    };
    case 'audit': return { title: 'Audit Logs', cta: null };
    case 'account': return { title: 'Account', cta: null };
    default: return { title: 'StoreOps', cta: null };
  }
}

function openMoreNavModal(overflowItems) {
  openModal({
    title: 'More sections',
    body: el('div', { className: 'more-menu-list' }, overflowItems.map((item) =>
      el('button', {
        type: 'button',
        className: `btn ${state.currentView === item.id ? 'btn-primary' : 'btn-secondary'} btn-block`,
        style: 'justify-content:flex-start;',
        onClick: () => {
          closeModal();
          navigateTo(item.id);
        },
      }, [icon(item.icon), el('span', { text: item.label })])
    )),
  });
}

function renderApp() {
  if (!state.authReady) return;
  if (!state.firebaseUser) {
    renderAuthScreen();
    return;
  }
  if (!state.profile) {
    renderInactiveScreen('Your login account does not have a StoreOps profile yet. Ask an active admin to finish provisioning your account.');
    return;
  }
  if (state.profile.active !== true) {
    renderInactiveScreen('This StoreOps account has been deactivated by an admin. All Firestore access is blocked by security rules.');
    return;
  }

  clearNode(rootEl);
  rootEl.className = '';

  const navItems = availableNavItems();
  const meta = viewMeta(state.currentView);
  const hasOverflow = navItems.length > 5;
  const mobilePrimary = hasOverflow ? navItems.slice(0, 4) : navItems;
  const mobileOverflow = hasOverflow ? navItems.slice(4) : [];
  const overflowActive = mobileOverflow.some((i) => i.id === state.currentView);
  const unread = unreadNotifCount();

  const sidebar = el('aside', { className: 'sidebar', 'aria-label': 'Primary navigation' }, [
    el('div', { className: 'sidebar-brand' }, [
      el('div', { className: 'brand-wordmark' }, [
        el('img', { src: '/icon.svg', alt: 'StoreOps' }),
        el('span', { text: 'StoreOps' }),
      ]),
    ]),
    el('nav', { className: 'sidebar-nav' }, navItems.map((item) =>
      el('button', {
        type: 'button',
        className: `side-nav-btn${state.currentView === item.id ? ' is-active' : ''}`,
        onClick: () => navigateTo(item.id),
      }, [icon(item.icon), el('span', { text: item.label })])
    )),
    el('div', { className: 'sidebar-footer' }, [
      el('div', { className: 'sidebar-user' }, [
        el('div', { className: 'sidebar-user-name', text: state.profile.name }),
        el('div', {
          className: 'sidebar-user-meta mono',
          text: `${state.profile.employeeId} · ${state.profile.role === 'admin' ? 'Admin' : 'Staff'}`,
        }),
      ]),
      renderInstallActionButton(true),
      el('button', {
        type: 'button',
        className: 'btn btn-dark-ghost btn-sm',
        text: 'Sign Out',
        onClick: async () => {
          const { auth } = getFirebase();
          await signOut(auth);
        },
      }),
    ]),
  ]);

  const bellBadge = el('span', {
    id: 'notif-bell-count',
    className: 'bell-count',
    hidden: unread === 0,
    text: unread > 99 ? '99+' : String(unread),
  });

  const bellBtn = el('button', {
    id: 'notif-bell-btn',
    type: 'button',
    className: 'bell-btn',
    'aria-label': unread > 0 ? `Notifications (${unread} unread)` : 'Notifications',
    title: 'Notifications',
    onClick: openNotificationsModal,
  }, [icon('bell'), bellBadge]);

  const topbar = el('header', { className: 'topbar' }, [
    el('div', { className: 'topbar-left' }, [
      el('img', { className: 'topbar-logo', src: '/icon.svg', alt: 'StoreOps' }),
      el('h1', { className: 'topbar-title', text: meta.title }),
    ]),
    el('div', { className: 'topbar-actions' }, [
      bellBtn,
      meta.cta
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: meta.cta.label,
            onClick: meta.cta.onClick,
          })
        : null,
    ]),
  ]);

  const mainEl = el('main', { id: 'main-view', className: 'main-content' });

  const bottomNavButtons = mobilePrimary.map((item) =>
    el('button', {
      type: 'button',
      className: `bottom-nav-btn${state.currentView === item.id ? ' is-active' : ''}`,
      onClick: () => navigateTo(item.id),
    }, [icon(item.icon), el('span', { text: item.label === 'Audit Logs' ? 'Audit' : item.label })])
  );
  if (hasOverflow) {
    bottomNavButtons.push(
      el('button', {
        type: 'button',
        className: `bottom-nav-btn${overflowActive ? ' is-active' : ''}`,
        onClick: () => openMoreNavModal(mobileOverflow),
      }, [icon('more'), el('span', { text: 'More' })])
    );
  }

  const bottomNav = el('nav', { className: 'bottom-nav', 'aria-label': 'Mobile navigation' }, bottomNavButtons);

  const shell = el('div', { className: 'shell' }, [
    sidebar,
    el('div', { className: 'workspace' }, [topbar, mainEl]),
    bottomNav,
  ]);

  rootEl.appendChild(shell);
  renderMainContentOnly();
}

function renderMainContentOnly() {
  const mainEl = document.getElementById('main-view');
  if (!mainEl) return;
  clearNode(mainEl);

  if (state.loading) {
    mainEl.appendChild(renderSkeleton(6));
    return;
  }

  if (state.error) {
    mainEl.appendChild(el('div', { className: 'panel' }, [
      renderErrorState(state.error, () => loadCurrentViewData()),
    ]));
    return;
  }

  switch (state.currentView) {
    case 'dashboard': mainEl.appendChild(renderDashboardView()); break;
    case 'tickets': mainEl.appendChild(renderTicketsView()); break;
    case 'tasks': mainEl.appendChild(renderTasksView()); break;
    case 'myWork': mainEl.appendChild(renderMyWorkView()); break;
    case 'stores': mainEl.appendChild(renderStoresView()); break;
    case 'inventory': mainEl.appendChild(renderInventoryView()); break;
    case 'expenses': mainEl.appendChild(renderExpensesView()); break;
    case 'staff': mainEl.appendChild(renderStaffView()); break;
    case 'audit': mainEl.appendChild(renderAuditView()); break;
    case 'account': mainEl.appendChild(renderAccountView()); break;
    default: mainEl.appendChild(renderDashboardView());
  }
}

// ---------------------------------------------------------------------------
// Dashboard View
// ---------------------------------------------------------------------------
function renderDashboardView() {
  const wrap = el('div');

  if (isAdmin()) {
    const m = computeAdminMetrics({
      stores: state.stores,
      users: state.users,
      inventory: state.inventory,
      expenses: state.expenses,
    });

    wrap.appendChild(el('div', { className: 'page-intro' }, [
      el('div', {}, [
        el('h2', { text: `Welcome back, ${state.profile.name}` }),
        el('p', { text: `Overview across all grocery stores and gas stations · ${m.monthPrefix}` }),
      ]),
    ]));

    wrap.appendChild(el('section', { className: 'kpi-grid', 'aria-label': 'Key operational metrics' }, [
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: 'Active stores' }),
        el('div', { className: 'kpi-value', text: String(m.activeStores) }),
        el('div', { className: 'kpi-sub tabular', text: `${m.totalStores} total locations` }),
      ]),
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: 'Active staff' }),
        el('div', { className: 'kpi-value', text: String(m.activeStaff) }),
        el('div', { className: 'kpi-sub tabular', text: `${m.totalStaff} total accounts` }),
      ]),
      el('div', { className: `kpi-card${m.expiringCount > 0 ? ' kpi-warn' : ''}` }, [
        el('div', { className: 'kpi-label', text: 'Expiring within 30 days' }),
        el('div', { className: 'kpi-value', text: String(m.expiringCount) }),
        el('div', { className: 'kpi-sub tabular', text: m.expiredCount > 0 ? `${m.expiredCount} already expired` : 'No expired items' }),
      ]),
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: 'Monthly expenses' }),
        el('div', { className: 'kpi-value', text: formatUsd(m.monthlyExpenseTotal) }),
        el('div', { className: 'kpi-sub tabular', text: `${m.monthExpenseCount} entries in ${m.monthPrefix}` }),
      ]),
    ]));

    const expiringPanel = el('section', { className: 'panel' }, [
      el('div', { className: 'panel-header' }, [
        el('h3', { text: 'Expiring inventory (next 30 days)' }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'View all inventory',
          onClick: () => navigateTo('inventory'),
        }),
      ]),
      m.expiringItems.length === 0
        ? renderEmptyState({
            title: 'No items expiring soon',
            description: 'Items with expiry dates within 30 days will appear here automatically.',
          })
        : el('div', { className: 'table-wrap' }, [
            el('table', { className: 'data-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Item' }),
                  el('th', { text: 'Store' }),
                  el('th', { className: 'num-col', text: 'Qty' }),
                  el('th', { className: 'num-col', text: 'Expiry' }),
                ]),
              ]),
              el('tbody', {}, m.expiringItems.slice(0, 8).map((item) =>
                el('tr', {}, [
                  el('td', {}, [
                    el('div', { className: 'row-primary', text: item.item }),
                    el('div', { className: 'row-meta mono', text: item.sku }),
                  ]),
                  el('td', { text: storeNameById(item.storeId) }),
                  el('td', { className: 'num-col', text: `${item.quantity} ${item.unit}` }),
                  el('td', { className: 'num-col' }, [
                    el('span', {
                      className: `status-text ${item.daysLeft < 0 ? 'status-inactive' : 'status-warn'}`,
                      text: item.daysLeft < 0 ? `${item.expiryDate} (Expired)` : `${item.expiryDate} (${item.daysLeft}d)`,
                    }),
                  ]),
                ])
              )),
            ]),
          ]),
    ]);

    const actionsPanel = el('section', { className: 'panel' }, [
      el('div', { className: 'panel-header' }, [el('h3', { text: 'Quick actions' })]),
      el('div', { className: 'panel-body quick-actions-list' }, [
        el('button', { type: 'button', className: 'btn btn-primary btn-block', text: 'Assign Task', onClick: () => openAssignTaskModal() }),
        el('button', { type: 'button', className: 'btn btn-secondary btn-block', text: 'New Maintenance Ticket', onClick: () => openNewTicketModal() }),
        el('button', { type: 'button', className: 'btn btn-secondary btn-block', text: 'Add Store', onClick: () => openStoreFormModal(null) }),
        el('button', { type: 'button', className: 'btn btn-secondary btn-block', text: 'Add Employee', onClick: () => openEmployeeFormModal(null) }),
        el('button', { type: 'button', className: 'btn btn-secondary btn-block', text: 'Add Inventory Item', onClick: () => openInventoryFormModal(null) }),
        el('button', { type: 'button', className: 'btn btn-secondary btn-block', text: 'Log Expense (USD)', onClick: () => openExpenseFormModal(null) }),
      ]),
    ]);

    wrap.appendChild(el('div', { className: 'split-grid' }, [expiringPanel, actionsPanel]));

    if (state.stores.length === 0) {
      wrap.appendChild(el('div', { className: 'panel', style: 'margin-top:20px;' }, [
        renderEmptyState({
          title: 'Start by adding your first store',
          description: 'Add each grocery store or gas station location to assign employees and begin tracking stock and expenses.',
          actionLabel: 'Add First Store',
          onAction: () => openStoreFormModal(null),
        }),
      ]));
    }
    return wrap;
  }

  // Employee Dashboard
  const activeAssigned = state.stores.filter((s) => s.active);
  const perms = PERMISSION_DEFINITIONS.filter((p) => hasPerm(p.key)).map((p) => p.label);

  wrap.appendChild(el('div', { className: 'page-intro' }, [
    el('div', {}, [
      el('h2', { text: `Hello, ${state.profile.name}` }),
      el('p', { text: `${state.profile.jobRole} · ${state.profile.employeeId}` }),
    ]),
  ]));

  wrap.appendChild(el('section', { className: 'kpi-grid' }, [
    el('div', { className: 'kpi-card' }, [
      el('div', { className: 'kpi-label', text: 'Assigned stores' }),
      el('div', { className: 'kpi-value', text: String(activeAssigned.length) }),
      el('div', { className: 'kpi-sub', text: activeAssigned.length ? 'Active locations' : 'No stores assigned yet' }),
    ]),
    hasPerm('viewInventory')
      ? el('div', { className: 'kpi-card' }, [
          el('div', { className: 'kpi-label', text: 'Tracked items' }),
          el('div', { className: 'kpi-value', text: String(state.inventory.length) }),
          el('div', { className: 'kpi-sub', text: 'Across assigned stores' }),
        ])
      : null,
    hasPerm('viewExpenses')
      ? el('div', { className: 'kpi-card' }, [
          el('div', { className: 'kpi-label', text: 'Month expenses' }),
          el('div', {
            className: 'kpi-value',
            text: formatUsd(
              state.expenses
                .filter((e) => (e.date || '').startsWith(currentMonthPrefix()))
                .reduce((s, e) => s + Number(e.amountUsd || 0), 0)
            ),
          }),
          el('div', { className: 'kpi-sub', text: currentMonthPrefix() }),
        ])
      : null,
  ]));

  wrap.appendChild(el('section', { className: 'panel' }, [
    el('div', { className: 'panel-header' }, [el('h3', { text: 'Your assigned stores' })]),
    activeAssigned.length === 0
      ? renderEmptyState({
          title: 'No stores assigned',
          description: 'Contact an admin to assign one or more grocery stores or gas stations to your Employee ID.',
        })
      : el('div', { className: 'panel-body' }, [
          el('div', { className: 'kv-list' }, activeAssigned.map((st) =>
            el('div', { className: 'kv-row' }, [
              el('div', {}, [
                el('div', { className: 'row-primary', text: st.name }),
                el('div', { className: 'row-meta', text: `${storeTypeLabel(st.type)} · ${st.address}` }),
              ]),
            ])
          )),
        ]),
  ]));

  wrap.appendChild(el('section', { className: 'panel', style: 'margin-top:20px;' }, [
    el('div', { className: 'panel-header' }, [el('h3', { text: 'Your permitted modules' })]),
    el('div', { className: 'panel-body' }, [
      el('p', {
        style: 'margin:0;color:var(--ink-secondary);font-size:14px;',
        text: perms.length ? perms.join(' · ') : 'No module permissions enabled yet. Ask your admin if you need access.',
      }),
    ]),
  ]));

  return wrap;
}

// ---------------------------------------------------------------------------
// Stores View
// ---------------------------------------------------------------------------
function renderStoresView() {
  const wrap = el('div');
  const searchInput = el('input', {
    className: 'input toolbar-search',
    type: 'search',
    placeholder: 'Search store name or address...',
    value: state.storeSearch,
    onInput: (e) => {
      state.storeSearch = e.target.value;
      state.storePage = 1;
      renderStoresList();
    },
  });

  const statusSeg = el('div', { className: 'segmented', role: 'group', 'aria-label': 'Filter by store status' }, [
    ['all', 'All'],
    ['active', 'Active'],
    ['inactive', 'Inactive'],
  ].map(([val, label]) =>
    el('button', {
      type: 'button',
      className: `seg-btn${state.storeStatusFilter === val ? ' is-active' : ''}`,
      text: label,
      onClick: () => {
        state.storeStatusFilter = val;
        state.storePage = 1;
        renderMainContentOnly();
      },
    })
  ));

  wrap.appendChild(el('div', { className: 'toolbar' }, [searchInput, isAdmin() ? statusSeg : null]));
  const panel = el('section', { className: 'panel', id: 'stores-panel' });
  wrap.appendChild(panel);
  renderStoresList(panel);
  return wrap;
}

function renderStoresList(panelEl = null) {
  const panel = panelEl || document.getElementById('stores-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.storeSearch.trim().toLowerCase();
  const filtered = state.stores.filter((st) => {
    if (state.storeStatusFilter === 'active' && !st.active) return false;
    if (state.storeStatusFilter === 'inactive' && st.active) return false;
    if (!q) return true;
    return `${st.name} ${st.address} ${storeTypeLabel(st.type)}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: state.stores.length === 0 ? 'No stores yet' : 'No matching stores',
      description: state.stores.length === 0
        ? (isAdmin() ? 'Add your first grocery store or gas station to begin operations.' : 'No stores are assigned to your account.')
        : 'Try clearing your search or status filter.',
      actionLabel: isAdmin() && state.stores.length === 0 ? 'Add Store' : '',
      onAction: isAdmin() ? () => openStoreFormModal(null) : null,
    }));
    return;
  }

  const start = (state.storePage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  const desktopTable = el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Store' }),
          el('th', { text: 'Type' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'Last updated' }),
          isAdmin() ? el('th', { className: 'num-col', text: 'Actions' }) : null,
        ]),
      ]),
      el('tbody', {}, pageRows.map((st) =>
        el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'row-primary', text: st.name }),
            el('div', { className: 'row-meta', text: st.address }),
          ]),
          el('td', { text: storeTypeLabel(st.type) }),
          el('td', {}, [
            el('span', {
              className: `status-text ${st.active ? 'status-active' : 'status-inactive'}`,
              text: st.active ? 'Active' : 'Inactive',
            }),
          ]),
          el('td', {}, [
            el('div', { className: 'row-meta', text: `${st.updatedByName || '—'} · ${formatTimestamp(st.updatedAt)}` }),
          ]),
          isAdmin()
            ? el('td', { className: 'num-col' }, [
                el('div', { className: 'row-actions' }, [
                  el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openStoreFormModal(st) }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    text: st.active ? 'Deactivate' : 'Reactivate',
                    onClick: () => confirmToggleStoreActive(st),
                  }),
                ]),
              ])
            : null,
        ])
      )),
    ]),
  ]);

  const mobileList = el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((st) =>
    el('div', { className: 'mobile-row' }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: st.name }),
          el('div', { className: 'row-meta', text: `${storeTypeLabel(st.type)} · ${st.address}` }),
        ]),
        el('span', {
          className: `status-text ${st.active ? 'status-active' : 'status-inactive'}`,
          text: st.active ? 'Active' : 'Inactive',
        }),
      ]),
      el('div', { className: 'row-meta', text: `Updated by ${st.updatedByName || '—'} · ${formatTimestamp(st.updatedAt)}` }),
      isAdmin()
        ? el('div', { className: 'mobile-row-actions' }, [
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openStoreFormModal(st) }),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: st.active ? 'Deactivate' : 'Reactivate',
              onClick: () => confirmToggleStoreActive(st),
            }),
          ])
        : null,
    ])
  ));

  panel.appendChild(desktopTable);
  panel.appendChild(mobileList);
  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.storePage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.storePage = next;
      renderStoresList();
    },
  }));
}

function openStoreFormModal(existing) {
  const isEdit = Boolean(existing);
  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const nameIn = el('input', { className: 'input', type: 'text', required: true, maxLength: LIMITS.storeNameMax, value: existing?.name || '', placeholder: 'e.g. Oakridge Market #4' });
  const typeIn = el('select', { className: 'select' }, STORE_TYPES.map((t) =>
    el('option', { value: t.value, selected: (existing?.type || 'combined') === t.value, text: t.label })
  ));
  const addrIn = el('input', { className: 'input', type: 'text', required: true, minLength: LIMITS.addressMin, maxLength: LIMITS.addressMax, value: existing?.address || '', placeholder: '1240 Main St, Austin, TX 78701' });

  let submitBtn = null;
  const body = el('form', {
    id: 'store-form',
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Store name' }), nameIn]),
    el('div', { className: 'field' }, [el('label', { text: 'Store type' }), typeIn]),
    el('div', { className: 'field' }, [el('label', { text: 'Street address' }), addrIn]),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Changes' : 'Create Store',
    onClick: async () => {
      errorBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        if (isEdit) {
          await updateStore(state.profile, existing, { name: nameIn.value, type: typeIn.value, address: addrIn.value });
          showToast('Store updated.', 'ok');
        } else {
          await createStore(state.profile, { name: nameIn.value, type: typeIn.value, address: addrIn.value });
          showToast('Store added.', 'ok');
        }
        closeModal();
        await loadCurrentViewData();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to save store.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Save Changes' : 'Create Store';
      }
    },
  });

  openModal({
    title: isEdit ? 'Edit Store' : 'Add Store',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

function confirmToggleStoreActive(st) {
  const nextActive = !st.active;
  openConfirmModal({
    title: nextActive ? 'Reactivate store?' : 'Deactivate store?',
    message: nextActive
      ? `${st.name} will accept new inventory and expense logs again.`
      : `${st.name} will be kept for historical reporting and audit records, but employees cannot log new inventory or expenses against it.`,
    confirmLabel: nextActive ? 'Reactivate' : 'Deactivate',
    danger: !nextActive,
    onConfirm: async () => {
      await setStoreActive(state.profile, st, nextActive);
      showToast(`${st.name} ${nextActive ? 'reactivated' : 'deactivated'}.`, 'ok');
      await loadCurrentViewData();
    },
  });
}

// ---------------------------------------------------------------------------
// Inventory View
// ---------------------------------------------------------------------------
function renderInventoryView() {
  const wrap = el('div');

  const searchInput = el('input', {
    className: 'input toolbar-search',
    type: 'search',
    placeholder: 'Search item name or SKU...',
    value: state.invSearch,
    onInput: (e) => {
      state.invSearch = e.target.value;
      state.invPage = 1;
      renderInventoryList();
    },
  });

  const storeSelect = el('select', {
    className: 'select toolbar-select',
    'aria-label': 'Filter by store',
    onChange: (e) => {
      state.invStoreFilter = e.target.value;
      state.invPage = 1;
      loadCurrentViewData();
    },
  }, [
    el('option', { value: '', text: isAdmin() ? 'All stores' : 'All assigned stores' }),
    ...state.stores.map((s) =>
      el('option', { value: s.storeId || s.id, selected: state.invStoreFilter === (s.storeId || s.id), text: `${s.name}${s.active ? '' : ' (Inactive)'}` })
    ),
  ]);

  const expirySeg = el('div', { className: 'segmented', role: 'group', 'aria-label': 'Filter by expiry' }, [
    ['all', 'All'],
    ['expiring', 'Expiring ≤ 30d'],
    ['expired', 'Expired'],
  ].map(([val, label]) =>
    el('button', {
      type: 'button',
      className: `seg-btn${state.invExpiryFilter === val ? ' is-active' : ''}`,
      text: label,
      onClick: () => {
        state.invExpiryFilter = val;
        state.invPage = 1;
        renderMainContentOnly();
      },
    })
  ));

  wrap.appendChild(el('div', { className: 'toolbar' }, [searchInput, storeSelect, expirySeg]));
  const panel = el('section', { className: 'panel', id: 'inventory-panel' });
  wrap.appendChild(panel);
  renderInventoryList(panel);
  return wrap;
}

function renderInventoryList(panelEl = null) {
  const panel = panelEl || document.getElementById('inventory-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.invSearch.trim().toLowerCase();
  const filtered = state.inventory
    .map((item) => ({ ...item, daysLeft: daysUntilDate(item.expiryDate) }))
    .filter((item) => {
      if (state.invExpiryFilter === 'expiring' && (item.daysLeft === null || item.daysLeft > 30 || item.daysLeft < 0)) return false;
      if (state.invExpiryFilter === 'expired' && (item.daysLeft === null || item.daysLeft >= 0)) return false;
      if (!q) return true;
      return `${item.item} ${item.sku} ${storeNameById(item.storeId)}`.toLowerCase().includes(q);
    });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: state.inventory.length === 0 ? 'No inventory items yet' : 'No matching items',
      description: state.inventory.length === 0
        ? 'Add stock items with SKU, quantity, unit, and optional expiry date.'
        : 'Adjust your search term, store filter, or expiry toggle.',
      actionLabel: hasPerm('addInventory') && state.inventory.length === 0 ? 'Add Item' : '',
      onAction: hasPerm('addInventory') ? () => openInventoryFormModal(null) : null,
    }));
    return;
  }

  const start = (state.invPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);
  const canEdit = hasPerm('editInventory');

  const expiryText = (item) => {
    if (!item.expiryDate) return el('span', { className: 'row-meta', text: '—' });
    if (item.daysLeft !== null && item.daysLeft < 0) {
      return el('span', { className: 'status-text status-inactive mono', text: `${item.expiryDate} (Expired)` });
    }
    if (item.daysLeft !== null && item.daysLeft <= 30) {
      return el('span', { className: 'status-text status-warn mono', text: `${item.expiryDate} (${item.daysLeft}d)` });
    }
    return el('span', { className: 'mono', text: item.expiryDate });
  };

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Item' }),
          el('th', { text: 'Store' }),
          el('th', { className: 'num-col', text: 'Quantity' }),
          el('th', { text: 'Expiry' }),
          el('th', { text: 'Audit' }),
          canEdit || isAdmin() ? el('th', { className: 'num-col', text: 'Actions' }) : null,
        ]),
      ]),
      el('tbody', {}, pageRows.map((item) =>
        el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'row-primary', text: item.item }),
            el('div', { className: 'row-meta mono', text: item.sku }),
          ]),
          el('td', { text: storeNameById(item.storeId) }),
          el('td', { className: 'num-col', text: `${item.quantity} ${item.unit}` }),
          el('td', {}, [expiryText(item)]),
          el('td', {}, [
            el('div', { className: 'row-meta', text: `${item.updatedByName || '—'} · ${formatTimestamp(item.updatedAt)}` }),
          ]),
          canEdit || isAdmin()
            ? el('td', { className: 'num-col' }, [
                el('div', { className: 'row-actions' }, [
                  canEdit ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openInventoryFormModal(item) }) : null,
                  isAdmin()
                    ? el('button', {
                        type: 'button',
                        className: 'btn btn-ghost btn-sm',
                        text: 'Delete',
                        onClick: () => openConfirmModal({
                          title: 'Delete inventory item?',
                          message: `Remove "${item.item}" (SKU ${item.sku}) permanently from ${storeNameById(item.storeId)}? An audit log entry will be recorded.`,
                          confirmLabel: 'Delete',
                          danger: true,
                          onConfirm: async () => {
                            await deleteInventoryItem(state.profile, item);
                            showToast('Inventory item deleted.', 'ok');
                            await loadCurrentViewData();
                          },
                        }),
                      })
                    : null,
                ]),
              ])
            : null,
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((item) =>
    el('div', { className: 'mobile-row' }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: item.item }),
          el('div', { className: 'row-meta mono', text: `${item.sku} · ${storeNameById(item.storeId)}` }),
        ]),
        el('div', { className: 'mono', style: 'font-weight:600;', text: `${item.quantity} ${item.unit}` }),
      ]),
      el('div', { className: 'row-meta' }, [
        el('span', { text: 'Expiry: ' }),
        expiryText(item),
      ]),
      el('div', { className: 'row-meta', text: `Updated by ${item.updatedByName || '—'} · ${formatTimestamp(item.updatedAt)}` }),
      canEdit || isAdmin()
        ? el('div', { className: 'mobile-row-actions' }, [
            canEdit ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openInventoryFormModal(item) }) : null,
            isAdmin()
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  text: 'Delete',
                  onClick: () => openConfirmModal({
                    title: 'Delete inventory item?',
                    message: `Remove "${item.item}" permanently?`,
                    confirmLabel: 'Delete',
                    danger: true,
                    onConfirm: async () => {
                      await deleteInventoryItem(state.profile, item);
                      showToast('Item deleted.', 'ok');
                      await loadCurrentViewData();
                    },
                  }),
                })
              : null,
          ])
        : null,
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.invPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.invPage = next;
      renderInventoryList();
    },
  }));
}

function openInventoryFormModal(existing) {
  const isEdit = Boolean(existing);
  const activeStores = state.stores.filter((s) => s.active || (isEdit && (s.storeId || s.id) === existing.storeId));
  if (!isEdit && activeStores.length === 0) {
    showToast('Add or assign an active store before logging inventory.', 'error');
    return;
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const storeIn = el('select', { className: 'select', disabled: isEdit }, activeStores.map((s) =>
    el('option', {
      value: s.storeId || s.id,
      selected: (existing?.storeId || state.invStoreFilter) === (s.storeId || s.id),
      text: s.name,
    })
  ));
  const itemIn = el('input', { className: 'input', type: 'text', required: true, maxLength: LIMITS.itemMax, value: existing?.item || '', placeholder: 'Whole Milk 1 Gal' });
  const skuIn = el('input', { className: 'input mono', type: 'text', required: true, maxLength: LIMITS.skuMax, value: existing?.sku || '', placeholder: 'MILK-1G-001' });
  const qtyIn = el('input', { className: 'input mono', type: 'number', step: 'any', min: '0', required: true, value: existing ? String(existing.quantity) : '0' });
  const unitIn = el('select', { className: 'select' }, INVENTORY_UNITS.map((u) =>
    el('option', { value: u.value, selected: (existing?.unit || 'each') === u.value, text: u.label })
  ));
  const expiryIn = el('input', { className: 'input mono', type: 'date', value: existing?.expiryDate || '' });

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [
      el('label', { text: 'Store' }),
      storeIn,
      isEdit ? el('div', { className: 'field-hint', text: 'Store assignment is locked on existing items to preserve audit integrity.' }) : null,
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Item name' }), itemIn]),
    el('div', { className: 'field' }, [el('label', { text: 'SKU' }), skuIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Quantity' }), qtyIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Unit' }), unitIn]),
    ]),
    el('div', { className: 'field' }, [
      el('label', { text: 'Expiry date (optional)' }),
      expiryIn,
      el('div', { className: 'field-hint', text: 'Items expiring within 30 days are flagged on the admin dashboard.' }),
    ]),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Item' : 'Add Item',
    onClick: async () => {
      errorBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        const payload = {
          storeId: isEdit ? existing.storeId : storeIn.value,
          item: itemIn.value,
          sku: skuIn.value,
          quantity: qtyIn.value,
          unit: unitIn.value,
          expiryDate: expiryIn.value,
        };
        if (isEdit) {
          await updateInventoryItem(state.profile, existing, payload);
          showToast('Inventory item updated.', 'ok');
        } else {
          await createInventoryItem(state.profile, payload);
          showToast('Inventory item added.', 'ok');
        }
        closeModal();
        await loadCurrentViewData();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to save inventory item.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Save Item' : 'Add Item';
      }
    },
  });

  openModal({
    title: isEdit ? 'Edit Inventory Item' : 'Add Inventory Item',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

// ---------------------------------------------------------------------------
// Expenses View
// ---------------------------------------------------------------------------
function renderExpensesView() {
  const wrap = el('div');

  const searchInput = el('input', {
    className: 'input toolbar-search',
    type: 'search',
    placeholder: 'Search note, category, or store...',
    value: state.expSearch,
    onInput: (e) => {
      state.expSearch = e.target.value;
      state.expPage = 1;
      renderExpensesList();
    },
  });

  const storeSelect = el('select', {
    className: 'select toolbar-select',
    'aria-label': 'Filter by store',
    onChange: (e) => {
      state.expStoreFilter = e.target.value;
      state.expPage = 1;
      loadCurrentViewData();
    },
  }, [
    el('option', { value: '', text: isAdmin() ? 'All stores' : 'All assigned stores' }),
    ...state.stores.map((s) =>
      el('option', { value: s.storeId || s.id, selected: state.expStoreFilter === (s.storeId || s.id), text: s.name })
    ),
  ]);

  const monthInput = el('input', {
    className: 'input mono toolbar-select',
    type: 'month',
    'aria-label': 'Filter by month',
    value: state.expMonthFilter,
    onChange: (e) => {
      state.expMonthFilter = e.target.value;
      state.expPage = 1;
      renderExpensesList();
    },
  });

  const clearMonthBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: 'All dates',
    onClick: () => {
      state.expMonthFilter = '';
      monthInput.value = '';
      state.expPage = 1;
      renderExpensesList();
    },
  });

  wrap.appendChild(el('div', { className: 'toolbar' }, [searchInput, storeSelect, monthInput, clearMonthBtn]));
  const panel = el('section', { className: 'panel', id: 'expenses-panel' });
  wrap.appendChild(panel);
  renderExpensesList(panel);
  return wrap;
}

function renderExpensesList(panelEl = null) {
  const panel = panelEl || document.getElementById('expenses-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.expSearch.trim().toLowerCase();
  const filtered = state.expenses.filter((exp) => {
    if (state.expMonthFilter && !(exp.date || '').startsWith(state.expMonthFilter)) return false;
    if (!q) return true;
    return `${expenseCategoryLabel(exp.category)} ${exp.note || ''} ${storeNameById(exp.storeId)} ${exp.date}`.toLowerCase().includes(q);
  });

  const sumUsd = filtered.reduce((acc, e) => acc + Number(e.amountUsd || 0), 0);
  panel.appendChild(el('div', { className: 'panel-header' }, [
    el('h3', { text: state.expMonthFilter ? `Expenses for ${state.expMonthFilter}` : 'All expenses' }),
    el('div', { className: 'mono', style: 'font-weight:700;font-size:15px;', text: formatUsd(sumUsd) }),
  ]));

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: state.expenses.length === 0 ? 'No expenses logged yet' : 'No matching expenses',
      description: state.expenses.length === 0
        ? 'Record fuel deliveries, restock invoices, utilities, or maintenance costs in USD.'
        : 'Try switching months or clearing your search.',
      actionLabel: hasPerm('addExpenses') && state.expenses.length === 0 ? 'Log Expense' : '',
      onAction: hasPerm('addExpenses') ? () => openExpenseFormModal(null) : null,
    }));
    return;
  }

  const start = (state.expPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Category & note' }),
          el('th', { text: 'Store' }),
          el('th', { text: 'Date' }),
          el('th', { className: 'num-col', text: 'Amount (USD)' }),
          el('th', { text: 'Recorded by' }),
          isAdmin() ? el('th', { className: 'num-col', text: 'Actions' }) : null,
        ]),
      ]),
      el('tbody', {}, pageRows.map((exp) =>
        el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'row-primary', text: expenseCategoryLabel(exp.category) }),
            exp.note ? el('div', { className: 'row-meta', text: exp.note }) : null,
          ]),
          el('td', { text: storeNameById(exp.storeId) }),
          el('td', { className: 'mono', text: exp.date }),
          el('td', { className: 'num-col', style: 'font-weight:600;', text: formatUsd(exp.amountUsd) }),
          el('td', {}, [
            el('div', { className: 'row-meta', text: `${exp.updatedByName || '—'} · ${formatTimestamp(exp.updatedAt)}` }),
          ]),
          isAdmin()
            ? el('td', { className: 'num-col' }, [
                el('div', { className: 'row-actions' }, [
                  el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openExpenseFormModal(exp) }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    text: 'Delete',
                    onClick: () => openConfirmModal({
                      title: 'Delete expense?',
                      message: `Delete ${expenseCategoryLabel(exp.category)} entry of ${formatUsd(exp.amountUsd)}?`,
                      confirmLabel: 'Delete',
                      danger: true,
                      onConfirm: async () => {
                        await deleteExpense(state.profile, exp);
                        showToast('Expense deleted.', 'ok');
                        await loadCurrentViewData();
                      },
                    }),
                  }),
                ]),
              ])
            : null,
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((exp) =>
    el('div', { className: 'mobile-row' }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: expenseCategoryLabel(exp.category) }),
          el('div', { className: 'row-meta', text: `${storeNameById(exp.storeId)} · ${exp.date}` }),
        ]),
        el('div', { className: 'mono', style: 'font-weight:700;', text: formatUsd(exp.amountUsd) }),
      ]),
      exp.note ? el('div', { style: 'font-size:13.5px;color:var(--ink-secondary);', text: exp.note }) : null,
      el('div', { className: 'row-meta', text: `${exp.updatedByName || '—'} · ${formatTimestamp(exp.updatedAt)}` }),
      isAdmin()
        ? el('div', { className: 'mobile-row-actions' }, [
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openExpenseFormModal(exp) }),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: 'Delete',
              onClick: () => openConfirmModal({
                title: 'Delete expense?',
                message: `Delete ${formatUsd(exp.amountUsd)} entry?`,
                confirmLabel: 'Delete',
                danger: true,
                onConfirm: async () => {
                  await deleteExpense(state.profile, exp);
                  showToast('Expense deleted.', 'ok');
                  await loadCurrentViewData();
                },
              }),
            }),
          ])
        : null,
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.expPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.expPage = next;
      renderExpensesList();
    },
  }));
}

function openExpenseFormModal(existing) {
  const isEdit = Boolean(existing);
  const activeStores = state.stores.filter((s) => s.active || (isEdit && (s.storeId || s.id) === existing.storeId));
  if (!isEdit && activeStores.length === 0) {
    showToast('Add or assign an active store before logging expenses.', 'error');
    return;
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const storeIn = el('select', { className: 'select', disabled: isEdit }, activeStores.map((s) =>
    el('option', { value: s.storeId || s.id, selected: (existing?.storeId || state.expStoreFilter) === (s.storeId || s.id), text: s.name })
  ));
  const catIn = el('select', { className: 'select' }, EXPENSE_CATEGORIES.map((c) =>
    el('option', { value: c.value, selected: (existing?.category || 'inventory_restock') === c.value, text: c.label })
  ));
  const amtIn = el('input', { className: 'input mono', type: 'number', step: '0.01', min: '0', required: true, value: existing ? String(existing.amountUsd) : '', placeholder: '0.00' });
  const dateIn = el('input', { className: 'input mono', type: 'date', required: true, value: existing?.date || todayIso() });
  const noteIn = el('textarea', { className: 'textarea', maxLength: LIMITS.noteMax, placeholder: 'Optional invoice number or description...' });
  noteIn.value = existing?.note || '';

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Store' }), storeIn]),
    el('div', { className: 'field' }, [el('label', { text: 'Category' }), catIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Amount (USD)' }), amtIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Date' }), dateIn]),
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Note' }), noteIn]),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Expense' : 'Log Expense',
    onClick: async () => {
      errorBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        const payload = {
          storeId: isEdit ? existing.storeId : storeIn.value,
          category: catIn.value,
          amountUsd: amtIn.value,
          date: dateIn.value,
          note: noteIn.value,
        };
        if (isEdit) {
          await updateExpense(state.profile, existing, payload);
          showToast('Expense updated.', 'ok');
        } else {
          await createExpense(state.profile, payload);
          showToast('Expense logged.', 'ok');
        }
        closeModal();
        await loadCurrentViewData();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to save expense.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Save Expense' : 'Log Expense';
      }
    },
  });

  openModal({
    title: isEdit ? 'Edit Expense' : 'Log Expense (USD)',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

// ---------------------------------------------------------------------------
// Staff View (Admin: full CRUD on /users + atomic /staffDirectory sync;
// Employee with viewStaff: read-only PII-free /staffDirectory)
// ---------------------------------------------------------------------------
function renderStaffView() {
  const wrap = el('div');

  if (isAdmin()) {
    wrap.appendChild(el('div', { className: 'callout callout-warn', style: 'margin-bottom:16px;' }, [
      el('strong', { text: 'Starter Tier note: ' }),
      el('span', {
        text: 'Creating employees works via Firebase Auth while keeping you signed in, and deactivating immediately revokes all Firestore access via security rules. Direct server-side password resets and disabling the underlying Firebase Auth login record require upgrading this project to a user-owned Google Cloud project with IAM enabled.',
      }),
    ]));
  } else {
    wrap.appendChild(el('div', { className: 'callout', style: 'margin-bottom:16px;' }, [
      el('span', { text: 'Showing coworker names and job roles for your assigned stores. Private emails and permission matrices are restricted to admins.' }),
    ]));
  }

  const searchInput = el('input', {
    className: 'input toolbar-search',
    type: 'search',
    placeholder: 'Search name, Employee ID, or job role...',
    value: state.staffSearch,
    onInput: (e) => {
      state.staffSearch = e.target.value;
      state.staffPage = 1;
      renderStaffList();
    },
  });

  const statusSeg = el('div', { className: 'segmented', role: 'group', 'aria-label': 'Filter by staff status' }, [
    ['all', 'All'],
    ['active', 'Active'],
    ['inactive', 'Inactive'],
  ].map(([val, label]) =>
    el('button', {
      type: 'button',
      className: `seg-btn${state.staffStatusFilter === val ? ' is-active' : ''}`,
      text: label,
      onClick: () => {
        state.staffStatusFilter = val;
        state.staffPage = 1;
        renderMainContentOnly();
      },
    })
  ));

  wrap.appendChild(el('div', { className: 'toolbar' }, [searchInput, isAdmin() ? statusSeg : null]));
  const panel = el('section', { className: 'panel', id: 'staff-panel' });
  wrap.appendChild(panel);
  renderStaffList(panel);
  return wrap;
}

function renderStaffList(panelEl = null) {
  const panel = panelEl || document.getElementById('staff-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.staffSearch.trim().toLowerCase();
  const filtered = state.users.filter((u) => {
    if (state.staffStatusFilter === 'active' && !u.active) return false;
    if (state.staffStatusFilter === 'inactive' && u.active) return false;
    if (!q) return true;
    return `${u.name} ${u.employeeId} ${u.jobRole} ${u.role}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: 'No staff records found',
      description: isAdmin()
        ? 'Add employees with an Employee ID, password, store assignments, and module permissions.'
        : 'No coworkers found for your assigned stores.',
      actionLabel: isAdmin() ? 'Add Employee' : '',
      onAction: isAdmin() ? () => openEmployeeFormModal(null) : null,
    }));
    return;
  }

  const start = (state.staffPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  const permSummary = (u) => {
    if (u.role === 'admin') return 'All permissions (Admin)';
    const enabled = PERMISSION_DEFINITIONS.filter((p) => u.permissions?.[p.key]).map((p) => p.label);
    return enabled.length ? enabled.join(' · ') : 'No module permissions';
  };

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Staff member' }),
          el('th', { text: 'Role & stores' }),
          isAdmin() ? el('th', { text: 'Permissions' }) : null,
          el('th', { text: 'Status' }),
          isAdmin() ? el('th', { className: 'num-col', text: 'Actions' }) : null,
        ]),
      ]),
      el('tbody', {}, pageRows.map((u) =>
        el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'row-primary', text: u.name }),
            el('div', { className: 'row-meta mono', text: isAdmin() ? `${u.employeeId} · ${u.email}` : u.employeeId }),
          ]),
          el('td', {}, [
            el('div', { text: `${u.jobRole} · ${u.role === 'admin' ? 'Admin' : 'Employee'}` }),
            el('div', {
              className: 'row-meta',
              text: u.role === 'admin'
                ? 'All stores'
                : (u.assignedStoreIds?.length ? u.assignedStoreIds.map(storeNameById).join(', ') : 'No stores assigned'),
            }),
          ]),
          isAdmin() ? el('td', {}, [el('div', { className: 'row-meta', text: permSummary(u) })]) : null,
          el('td', {}, [
            el('span', {
              className: `status-text ${u.active ? 'status-active' : 'status-inactive'}`,
              text: u.active ? 'Active' : 'Inactive',
            }),
          ]),
          isAdmin()
            ? el('td', { className: 'num-col' }, [
                el('div', { className: 'row-actions' }, [
                  el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openEmployeeFormModal(u) }),
                  u.uid !== state.profile.uid
                    ? el('button', {
                        type: 'button',
                        className: 'btn btn-ghost btn-sm',
                        text: u.active ? 'Deactivate' : 'Reactivate',
                        onClick: () => confirmToggleUserActive(u),
                      })
                    : null,
                ]),
              ])
            : null,
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((u) =>
    el('div', { className: 'mobile-row' }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: u.name }),
          el('div', { className: 'row-meta mono', text: `${u.employeeId} · ${u.jobRole}` }),
        ]),
        el('span', {
          className: `status-text ${u.active ? 'status-active' : 'status-inactive'}`,
          text: u.active ? 'Active' : 'Inactive',
        }),
      ]),
      el('div', {
        className: 'row-meta',
        text: u.role === 'admin'
          ? 'Admin · All stores'
          : (u.assignedStoreIds?.length ? u.assignedStoreIds.map(storeNameById).join(', ') : 'No stores assigned'),
      }),
      isAdmin() ? el('div', { className: 'row-meta', text: permSummary(u) }) : null,
      isAdmin()
        ? el('div', { className: 'mobile-row-actions' }, [
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Edit', onClick: () => openEmployeeFormModal(u) }),
            u.uid !== state.profile.uid
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  text: u.active ? 'Deactivate' : 'Reactivate',
                  onClick: () => confirmToggleUserActive(u),
                })
              : null,
          ])
        : null,
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.staffPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.staffPage = next;
      renderStaffList();
    },
  }));
}

function openEmployeeFormModal(existing) {
  const isEdit = Boolean(existing);
  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const emailHint = el('div', {
    className: 'field-hint mono',
    text: isEdit ? existing.email : 'Maps to e.g. e201@storeops.local',
  });

  const nameIn = el('input', { className: 'input', type: 'text', required: true, maxLength: LIMITS.nameMax, value: existing?.name || '', placeholder: 'Jordan Rivera' });
  const empIdIn = el('input', {
    className: 'input mono',
    type: 'text',
    required: true,
    disabled: isEdit,
    maxLength: LIMITS.employeeIdMax,
    value: existing?.employeeId || '',
    placeholder: 'E201',
    onInput: (e) => {
      const val = normalizeEmployeeId(e.target.value);
      emailHint.textContent = val ? `Auth email: ${employeeIdToEmail(val)}` : 'Maps to e.g. e201@storeops.local';
    },
  });
  const pwIn = isEdit ? null : el('input', { className: 'input', type: 'password', required: true, minLength: 8, placeholder: 'Minimum 8 characters' });
  const jobRoleIn = el('input', { className: 'input', type: 'text', required: true, maxLength: LIMITS.jobRoleMax, value: existing?.jobRole || 'Store Associate', placeholder: 'Store Manager' });
  const roleIn = el('select', { className: 'select', disabled: existing?.uid === state.profile.uid }, [
    el('option', { value: 'employee', selected: (existing?.role || 'employee') === 'employee', text: 'Employee (scoped by stores & permissions)' }),
    el('option', { value: 'admin', selected: existing?.role === 'admin', text: 'Admin (full access)' }),
  ]);

  const selectedStores = new Set(existing?.assignedStoreIds || []);
  const storeCheckboxes = el('div', { className: 'checkbox-list' }, state.stores.length === 0
    ? [el('div', { className: 'field-hint', style: 'padding:6px;', text: 'No stores created yet. Add stores first to assign them.' })]
    : state.stores.map((s) => {
        const sid = s.storeId || s.id;
        const cb = el('input', {
          type: 'checkbox',
          checked: selectedStores.has(sid),
          onChange: () => {
            if (cb.checked) selectedStores.add(sid);
            else selectedStores.delete(sid);
          },
        });
        return el('label', { className: 'checkbox-row' }, [
          cb,
          el('span', { text: `${s.name} · ${storeTypeLabel(s.type)}${s.active ? '' : ' (Inactive)'}` }),
        ]);
      }));

  const currentPerms = { ...emptyPermissions(), ...(existing?.permissions || {}) };
  const permBoxes = el('div', { className: 'checkbox-list' }, PERMISSION_DEFINITIONS.map((def) => {
    const cb = el('input', {
      type: 'checkbox',
      checked: Boolean(currentPerms[def.key]),
      onChange: () => { currentPerms[def.key] = cb.checked; },
    });
    return el('label', { className: 'checkbox-row' }, [
      cb,
      el('div', {}, [
        el('div', { style: 'font-weight:600;font-size:13.5px;', text: def.label }),
        el('div', { className: 'field-hint', text: def.description }),
      ]),
    ]);
  }));

  const employeeOnlySections = el('div', { className: 'form-stack', hidden: roleIn.value === 'admin' }, [
    el('div', { className: 'field' }, [el('label', { text: 'Assigned stores (up to 25)' }), storeCheckboxes]),
    el('div', { className: 'field' }, [el('label', { text: 'Module permissions' }), permBoxes]),
  ]);

  roleIn.addEventListener('change', () => {
    employeeOnlySections.hidden = roleIn.value === 'admin';
  });

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Full name' }), nameIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Employee ID' }), empIdIn, emailHint]),
      el('div', { className: 'field' }, [el('label', { text: 'Job role' }), jobRoleIn]),
    ]),
    !isEdit
      ? el('div', { className: 'field' }, [el('label', { text: 'Initial password' }), pwIn])
      : el('div', { className: 'callout' }, [
          el('strong', { text: 'Password reset: ' }),
          el('span', {
            text: 'Direct admin password reset is unavailable on Starter Tier (requires upgrading for Firebase Admin SDK IAM). To reset this password right now, update it in Firebase Console → Authentication → Users.',
          }),
        ]),
    el('div', { className: 'field' }, [el('label', { text: 'Access tier' }), roleIn]),
    employeeOnlySections,
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Employee' : 'Create Employee',
    onClick: async () => {
      errorBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = isEdit ? 'Saving...' : 'Creating...';
      try {
        if (isEdit) {
          await updateEmployee(state.profile, existing, {
            name: nameIn.value,
            jobRole: jobRoleIn.value,
            role: roleIn.value,
            assignedStoreIds: Array.from(selectedStores),
            permissions: currentPerms,
          });
          showToast('Employee updated.', 'ok');
        } else {
          await createEmployee(state.profile, {
            employeeId: empIdIn.value,
            password: pwIn.value,
            name: nameIn.value,
            jobRole: jobRoleIn.value,
            role: roleIn.value,
            assignedStoreIds: Array.from(selectedStores),
            permissions: currentPerms,
          });
          showToast('Employee account created.', 'ok');
        }
        closeModal();
        await loadCurrentViewData();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || formatAuthError(err);
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Save Employee' : 'Create Employee';
      }
    },
  });

  openModal({
    title: isEdit ? `Edit ${existing.name}` : 'Add Employee',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

function confirmToggleUserActive(u) {
  const nextActive = !u.active;
  openConfirmModal({
    title: nextActive ? 'Reactivate employee?' : 'Deactivate employee?',
    message: nextActive
      ? `${u.name} (${u.employeeId}) will regain Firestore access according to their assigned stores and permissions.`
      : `${u.name} (${u.employeeId}) will immediately lose all Firestore read/write access via security rules. Disabling the underlying Firebase Auth login record requires upgrading the project for Firebase Admin SDK access.`,
    confirmLabel: nextActive ? 'Reactivate' : 'Deactivate',
    danger: !nextActive,
    onConfirm: async () => {
      await setEmployeeActive(state.profile, u, nextActive);
      showToast(`${u.name} ${nextActive ? 'reactivated' : 'deactivated'}.`, 'ok');
      await loadCurrentViewData();
    },
  });
}

// ---------------------------------------------------------------------------
// Audit Logs View (Admin Only)
// ---------------------------------------------------------------------------
function renderAuditView() {
  const wrap = el('div');

  const searchInput = el('input', {
    className: 'input toolbar-search',
    type: 'search',
    placeholder: 'Search summary, actor, or Employee ID...',
    value: state.auditSearch,
    onInput: (e) => {
      state.auditSearch = e.target.value;
      state.auditPage = 1;
      renderAuditList();
    },
  });

  const colSelect = el('select', {
    className: 'select toolbar-select',
    'aria-label': 'Filter by collection',
    onChange: (e) => {
      state.auditColFilter = e.target.value;
      state.auditPage = 1;
      renderAuditList();
    },
  }, [
    ['all', 'All collections'],
    ['stores', 'Stores'],
    ['users', 'Staff'],
    ['inventory', 'Inventory'],
    ['expenses', 'Expenses'],
    ['maintenanceTickets', 'Tickets'],
    ['tasks', 'Tasks'],
    ['config', 'Setup'],
  ].map(([val, label]) =>
    el('option', { value: val, selected: state.auditColFilter === val, text: label })
  ));

  wrap.appendChild(el('div', { className: 'toolbar' }, [searchInput, colSelect]));
  const panel = el('section', { className: 'panel', id: 'audit-panel' });
  wrap.appendChild(panel);
  renderAuditList(panel);
  return wrap;
}

function renderAuditList(panelEl = null) {
  const panel = panelEl || document.getElementById('audit-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.auditSearch.trim().toLowerCase();
  const filtered = state.auditLogs.filter((log) => {
    if (state.auditColFilter !== 'all' && log.collectionName !== state.auditColFilter) return false;
    if (!q) return true;
    return `${log.summary} ${log.actorName} ${log.actorEmployeeId} ${log.action} ${log.collectionName}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: 'No audit events found',
      description: 'Every create, edit, deactivation, and deletion across StoreOps is permanently appended here.',
    }));
    return;
  }

  const start = (state.auditPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'When' }),
          el('th', { text: 'Actor' }),
          el('th', { text: 'Action' }),
          el('th', { text: 'Summary' }),
        ]),
      ]),
      el('tbody', {}, pageRows.map((log) =>
        el('tr', {}, [
          el('td', { className: 'mono', style: 'white-space:nowrap;font-size:13px;', text: formatTimestamp(log.timestamp) }),
          el('td', {}, [
            el('div', { className: 'row-primary', text: log.actorName }),
            el('div', { className: 'row-meta mono', text: log.actorEmployeeId }),
          ]),
          el('td', { text: `${log.action} · ${log.collectionName}` }),
          el('td', {}, [
            el('div', { text: log.summary }),
            log.storeId ? el('div', { className: 'row-meta', text: storeNameById(log.storeId) }) : null,
          ]),
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((log) =>
    el('div', { className: 'mobile-row' }, [
      el('div', { className: 'row-primary', text: `${log.action} · ${log.collectionName}` }),
      el('div', { style: 'font-size:13.5px;color:var(--ink-secondary);', text: log.summary }),
      el('div', { className: 'row-meta mono', text: `${log.actorName} (${log.actorEmployeeId}) · ${formatTimestamp(log.timestamp)}` }),
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.auditPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.auditPage = next;
      renderAuditList();
    },
  }));
}

// ---------------------------------------------------------------------------
// Account & PWA Settings View
// ---------------------------------------------------------------------------
function renderAccountView() {
  const wrap = el('div');

  const installBtn = renderInstallActionButton(false);

  wrap.appendChild(el('section', { className: 'panel' }, [
    el('div', { className: 'panel-header' }, [el('h3', { text: 'Your profile' })]),
    el('div', { className: 'panel-body' }, [
      el('div', { className: 'kv-list' }, [
        el('div', { className: 'kv-row' }, [el('span', { className: 'kv-key', text: 'Name' }), el('span', { className: 'kv-val', text: state.profile.name })]),
        el('div', { className: 'kv-row' }, [el('span', { className: 'kv-key', text: 'Employee ID' }), el('span', { className: 'kv-val mono', text: state.profile.employeeId })]),
        el('div', { className: 'kv-row' }, [el('span', { className: 'kv-key', text: 'Internal login email' }), el('span', { className: 'kv-val mono', text: state.profile.email })]),
        el('div', { className: 'kv-row' }, [el('span', { className: 'kv-key', text: 'Job role' }), el('span', { className: 'kv-val', text: state.profile.jobRole })]),
        el('div', { className: 'kv-row' }, [el('span', { className: 'kv-key', text: 'Access tier' }), el('span', { className: 'kv-val', text: state.profile.role === 'admin' ? 'Admin' : 'Employee' })]),
      ]),
      el('div', { style: 'margin-top:16px;display:flex;flex-wrap:wrap;gap:10px;' }, [
        state.firebaseUser?.providerData?.some((p) => p.providerId === 'password')
          ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Change my password', onClick: openChangeOwnPasswordModal })
          : null,
        installBtn,
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: 'Sign Out',
          onClick: async () => {
            const { auth } = getFirebase();
            await signOut(auth);
          },
        }),
      ]),
    ]),
  ]));

  wrap.appendChild(el('section', { className: 'panel', style: 'margin-top:20px;' }, [
    el('div', { className: 'panel-header' }, [el('h3', { text: 'Environment capabilities' })]),
    el('div', { className: 'panel-body form-stack' }, [
      el('div', { className: 'callout' }, [
        el('strong', { text: 'Offline persistence: ' }),
        el('span', { text: 'Enabled via Firestore multi-tab IndexedDB cache and StoreOps service worker.' }),
      ]),
      el('div', { className: 'callout callout-warn' }, [
        el('strong', { text: 'Phase 2 transaction mode (Starter Tier): ' }),
        el('span', {
          text: state.capabilities?.phase2Message
            || 'Server-side ticket/task endpoints require Firebase Admin SDK IAM access. Changes use online-only Firestore atomic transactions enforced by security rules and refuse to save offline.',
        }),
      ]),
      el('p', {
        style: 'margin:0;font-size:13.5px;color:var(--ink-muted);',
        text: 'Phase 3 reserved (locked deny-all in Firestore rules): excessRequests with admin-only adminRouting/source isolation so employees can never read the source store.',
      }),
    ]),
  ]));

  return wrap;
}

function openChangeOwnPasswordModal() {
  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const curPw = el('input', { className: 'input', type: 'password', autocomplete: 'current-password', required: true });
  const newPw = el('input', { className: 'input', type: 'password', autocomplete: 'new-password', minLength: 8, required: true, placeholder: 'Minimum 8 characters' });

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Current password' }), curPw]),
    el('div', { className: 'field' }, [el('label', { text: 'New password' }), newPw]),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Update Password',
    onClick: async () => {
      errorBox.hidden = true;
      if (newPw.value.length < 8) {
        errorBox.textContent = 'New password must be at least 8 characters.';
        errorBox.hidden = false;
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Updating...';
      try {
        const { auth } = getFirebase();
        const user = auth.currentUser;
        const cred = EmailAuthProvider.credential(user.email, curPw.value);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, newPw.value);
        closeModal();
        showToast('Your password has been updated.', 'ok');
      } catch (err) {
        errorBox.textContent = formatAuthError(err);
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Update Password';
      }
    },
  });

  openModal({
    title: 'Change my password',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

// ---------------------------------------------------------------------------
// Phase 2: Notifications Bell Drawer, Tickets, Tasks & My Work
// ---------------------------------------------------------------------------
function openNotificationsModal() {
  const list = state.notifications;
  const body = el('div', { className: 'form-stack' }, [
    el('p', {
      className: 'field-hint',
      style: 'margin:0;',
      text: 'Updated live. Tap any notification to open the ticket or task and mark it read.',
    }),
    list.length === 0
      ? renderEmptyState({
          title: 'You are all caught up',
          description: 'Assignments, reassignments, new tickets, notes, and Done alerts will appear here in real time.',
        })
      : el('div', { className: 'notif-list' }, list.map((n) =>
          el('button', {
            type: 'button',
            className: `notif-item${n.read ? '' : ' is-unread'}`,
            onClick: async () => {
              if (!n.read) {
                try {
                  await markNotificationRead(n.id);
                } catch (err) {
                  showToast(err?.friendlyMessage || 'Unable to mark notification as read.', 'error');
                  return;
                }
              }
              closeModal();
              try {
                if (n.itemType === 'ticket') {
                  const ticket = await getTicketById(n.itemId);
                  if (!ticket) {
                    showToast('Ticket is no longer accessible or was not found.', 'error');
                    return;
                  }
                  openTicketDetailModal(ticket);
                } else {
                  const task = await getTaskById(n.itemId);
                  if (!task) {
                    showToast('Task is no longer accessible or was not found.', 'error');
                    return;
                  }
                  openTaskDetailModal(task);
                }
              } catch (err) {
                showToast(err?.friendlyMessage || 'Unable to open item.', 'error');
              }
            },
          }, [
            el('div', { className: 'notif-item-top' }, [
              el('span', { className: 'notif-item-title', text: n.title }),
              !n.read ? el('span', { className: 'status-text status-info', style: 'font-size:11.5px;', text: 'Unread' }) : null,
            ]),
            el('div', { className: 'notif-item-msg', text: n.message }),
            el('div', { className: 'notif-item-meta mono', text: `${n.actorName || 'System'} · ${formatTimestamp(n.createdAt)}` }),
          ])
        )),
  ]);

  openModal({
    title: `Notifications${unreadNotifCount() ? ` (${unreadNotifCount()} unread)` : ''}`,
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Close', onClick: closeModal }),
    ],
  });
}

function starterTierPhase2Notice() {
  return el('div', { className: 'callout callout-warn', style: 'margin-bottom:16px;' }, [
    el('strong', { text: 'Online-only saves (Starter Tier): ' }),
    el('span', {
      text: 'Ticket and task updates run as atomic Firestore transactions enforced by security rules, writing history and notifications together. If you are offline, changes are blocked and never saved silently.',
    }),
  ]);
}

function uniqueAssigneesFrom(items) {
  const map = new Map();
  for (const item of items) {
    if (item.assigneeUid && item.assigneeName) {
      map.set(item.assigneeUid, `${item.assigneeName}${item.assigneeEmployeeId ? ` (${item.assigneeEmployeeId})` : ''}`);
    }
  }
  return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
}

function uniqueStoresFrom(items) {
  const map = new Map();
  for (const s of state.stores) {
    map.set(s.storeId || s.id, s.name);
  }
  for (const item of items) {
    if (item.storeId && item.storeName && !map.has(item.storeId)) {
      map.set(item.storeId, item.storeName);
    }
  }
  return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
}

function renderTicketsView() {
  const wrap = el('div');
  wrap.appendChild(starterTierPhase2Notice());

  const searchIn = el('input', {
    className: 'input',
    type: 'search',
    placeholder: 'Search ticket #, title, store, or reporter...',
    value: state.tktSearch,
    onInput: (e) => {
      state.tktSearch = e.target.value;
      state.tktPage = 1;
      renderTicketsList();
    },
  });

  const storeOptions = uniqueStoresFrom(state.tickets);
  const storeSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tickets by store',
    onChange: (e) => {
      state.tktStoreFilter = e.target.value;
      state.tktPage = 1;
      renderTicketsList();
    },
  }, [
    el('option', { value: '', text: 'All stores' }),
    ...storeOptions.map(([id, name]) => el('option', { value: id, selected: state.tktStoreFilter === id, text: name })),
  ]);

  const statusSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tickets by status',
    onChange: (e) => {
      state.tktStatusFilter = e.target.value;
      state.tktPage = 1;
      renderTicketsList();
    },
  }, [
    el('option', { value: 'all', text: 'All statuses' }),
    ...TICKET_STATUSES.map((s) => el('option', { value: s.value, selected: state.tktStatusFilter === s.value, text: s.label })),
  ]);

  const prioSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tickets by priority',
    onChange: (e) => {
      state.tktPriorityFilter = e.target.value;
      state.tktPage = 1;
      renderTicketsList();
    },
  }, [
    el('option', { value: 'all', text: 'All priorities' }),
    ...PRIORITIES.map((p) => el('option', { value: p.value, selected: state.tktPriorityFilter === p.value, text: p.label })),
  ]);

  const assigneeOpts = isAdmin()
    ? state.assignableStaff.map((u) => [u.uid || u.id, `${u.name} (${u.employeeId})`])
    : uniqueAssigneesFrom(state.tickets);
  const assigneeSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tickets by assignee',
    onChange: (e) => {
      state.tktAssigneeFilter = e.target.value;
      state.tktPage = 1;
      renderTicketsList();
    },
  }, [
    el('option', { value: 'all', text: 'All assignees' }),
    el('option', { value: '__unassigned__', selected: state.tktAssigneeFilter === '__unassigned__', text: 'Unassigned' }),
    ...assigneeOpts.map(([uid, label]) => el('option', { value: uid, selected: state.tktAssigneeFilter === uid, text: label })),
  ]);

  wrap.appendChild(el('div', { className: 'filter-grid filter-grid-5' }, [
    searchIn,
    storeSel,
    statusSel,
    prioSel,
    assigneeSel,
  ]));

  const panel = el('section', { className: 'panel', id: 'tickets-panel' });
  wrap.appendChild(panel);
  renderTicketsList(panel);
  return wrap;
}

function renderTicketsList(panelEl = null) {
  const panel = panelEl || document.getElementById('tickets-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.tktSearch.trim().toLowerCase();
  const filtered = state.tickets.filter((t) => {
    if (state.tktStoreFilter && t.storeId !== state.tktStoreFilter) return false;
    if (state.tktStatusFilter !== 'all' && t.status !== state.tktStatusFilter) return false;
    if (state.tktPriorityFilter !== 'all' && t.priority !== state.tktPriorityFilter) return false;
    if (state.tktAssigneeFilter === '__unassigned__' && t.assigneeUid) return false;
    if (state.tktAssigneeFilter !== 'all' && state.tktAssigneeFilter !== '__unassigned__' && t.assigneeUid !== state.tktAssigneeFilter) return false;
    if (!q) return true;
    return `${t.ticketNumber} ${t.title} ${t.description} ${t.storeName} ${t.raisedByName} ${t.assigneeName} ${ticketCategoryLabel(t.category)}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    const canRaise = isAdmin() || hasPerm('raiseTickets');
    panel.appendChild(renderEmptyState({
      title: state.tickets.length === 0 ? 'No maintenance tickets yet' : 'No matching tickets',
      description: state.tickets.length === 0
        ? (canRaise
            ? 'Raise a maintenance ticket for an assigned store so the owner can assign and track it.'
            : 'Tickets you raise or are assigned to will appear here automatically.')
        : 'Try adjusting your search or filter selections.',
      actionLabel: canRaise && state.tickets.length === 0 ? 'New Ticket' : '',
      onAction: canRaise ? () => openNewTicketModal() : null,
    }));
    return;
  }

  const start = (state.tktPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Store' }),
          el('th', { text: 'Problem' }),
          el('th', { text: 'Raised by' }),
          el('th', { text: 'Assigned to' }),
          el('th', { text: 'Priority' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'Last update' }),
        ]),
      ]),
      el('tbody', {}, pageRows.map((t) =>
        el('tr', { className: 'row-clickable', onClick: () => openTicketDetailModal(t) }, [
          el('td', { text: storeNameById(t.storeId, t.storeName) }),
          el('td', {}, [
            el('button', {
              type: 'button',
              className: 'link-btn',
              text: t.title,
              onClick: (e) => { e.stopPropagation(); openTicketDetailModal(t); },
            }),
            el('div', { className: 'row-meta mono', text: `${t.ticketNumber} · ${ticketCategoryLabel(t.category)}` }),
          ]),
          el('td', {}, [
            el('div', { text: t.raisedByName || '—' }),
            el('div', { className: 'row-meta mono', text: t.raisedByEmployeeId || '' }),
          ]),
          el('td', {}, [
            t.assigneeName
              ? el('div', {}, [
                  el('div', { text: t.assigneeName }),
                  el('div', { className: 'row-meta mono', text: t.assigneeEmployeeId || '' }),
                ])
              : el('span', { className: 'row-meta', text: 'Unassigned' }),
          ]),
          el('td', {}, [
            el('span', { className: `status-text ${priorityClass(t.priority)}`, text: priorityLabel(t.priority) }),
          ]),
          el('td', {}, [
            el('span', { className: `status-text ${statusClass(t.status)}`, text: statusLabel(t.status) }),
          ]),
          el('td', {}, [
            el('div', { className: 'row-meta', text: formatTimestamp(t.updatedAt) }),
            el('div', { className: 'row-meta', text: t.updatedByName || '—' }),
          ]),
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((t) =>
    el('div', { className: 'mobile-row row-clickable', onClick: () => openTicketDetailModal(t) }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: t.title }),
          el('div', { className: 'row-meta mono', text: `${t.ticketNumber} · ${storeNameById(t.storeId, t.storeName)}` }),
        ]),
        el('span', { className: `status-text ${statusClass(t.status)}`, text: statusLabel(t.status) }),
      ]),
      el('div', { className: 'row-meta', text: `${ticketCategoryLabel(t.category)} · ${priorityLabel(t.priority)} priority · Assigned: ${t.assigneeName || 'Unassigned'}` }),
      el('div', { className: 'row-meta', text: `Raised by ${t.raisedByName || '—'} · Updated ${formatTimestamp(t.updatedAt)}` }),
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.tktPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.tktPage = next;
      renderTicketsList();
    },
  }));
}

function renderTasksView() {
  const wrap = el('div');
  wrap.appendChild(starterTierPhase2Notice());

  const searchIn = el('input', {
    className: 'input',
    type: 'search',
    placeholder: 'Search task #, title, store, or assignee...',
    value: state.tskSearch,
    onInput: (e) => {
      state.tskSearch = e.target.value;
      state.tskPage = 1;
      renderTasksList();
    },
  });

  const storeOptions = uniqueStoresFrom(state.tasks);
  const storeSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tasks by store',
    onChange: (e) => {
      state.tskStoreFilter = e.target.value;
      state.tskPage = 1;
      renderTasksList();
    },
  }, [
    el('option', { value: '', text: 'All stores' }),
    ...storeOptions.map(([id, name]) => el('option', { value: id, selected: state.tskStoreFilter === id, text: name })),
  ]);

  const statusSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tasks by status',
    onChange: (e) => {
      state.tskStatusFilter = e.target.value;
      state.tskPage = 1;
      renderTasksList();
    },
  }, [
    el('option', { value: 'all', text: 'All statuses' }),
    ...TASK_STATUSES.map((s) => el('option', { value: s.value, selected: state.tskStatusFilter === s.value, text: s.label })),
  ]);

  const prioSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tasks by priority',
    onChange: (e) => {
      state.tskPriorityFilter = e.target.value;
      state.tskPage = 1;
      renderTasksList();
    },
  }, [
    el('option', { value: 'all', text: 'All priorities' }),
    ...PRIORITIES.map((p) => el('option', { value: p.value, selected: state.tskPriorityFilter === p.value, text: p.label })),
  ]);

  const assigneeOpts = isAdmin()
    ? state.assignableStaff.map((u) => [u.uid || u.id, `${u.name} (${u.employeeId})`])
    : uniqueAssigneesFrom(state.tasks);
  const assigneeSel = el('select', {
    className: 'select',
    'aria-label': 'Filter tasks by assignee',
    onChange: (e) => {
      state.tskAssigneeFilter = e.target.value;
      state.tskPage = 1;
      renderTasksList();
    },
  }, [
    el('option', { value: 'all', text: 'All assignees' }),
    ...assigneeOpts.map(([uid, label]) => el('option', { value: uid, selected: state.tskAssigneeFilter === uid, text: label })),
  ]);

  wrap.appendChild(el('div', { className: 'filter-grid filter-grid-5' }, [
    searchIn,
    storeSel,
    statusSel,
    prioSel,
    assigneeSel,
  ]));

  const panel = el('section', { className: 'panel', id: 'tasks-panel' });
  wrap.appendChild(panel);
  renderTasksList(panel);
  return wrap;
}

function renderTasksList(panelEl = null) {
  const panel = panelEl || document.getElementById('tasks-panel');
  if (!panel) return;
  clearNode(panel);

  const q = state.tskSearch.trim().toLowerCase();
  const filtered = state.tasks.filter((t) => {
    if (state.tskStoreFilter && t.storeId !== state.tskStoreFilter) return false;
    if (state.tskStatusFilter !== 'all' && t.status !== state.tskStatusFilter) return false;
    if (state.tskPriorityFilter !== 'all' && t.priority !== state.tskPriorityFilter) return false;
    if (state.tskAssigneeFilter !== 'all' && t.assigneeUid !== state.tskAssigneeFilter) return false;
    if (!q) return true;
    return `${t.taskNumber} ${t.title} ${t.description} ${t.storeName} ${t.assigneeName} ${t.assigneeEmployeeId}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: state.tasks.length === 0 ? 'No tasks assigned yet' : 'No matching tasks',
      description: state.tasks.length === 0
        ? 'Use "Assign Task" to assign store work with a priority and due date to any active employee.'
        : 'Try adjusting your search or filter selections.',
      actionLabel: isAdmin() && state.tasks.length === 0 ? 'Assign Task' : '',
      onAction: isAdmin() ? () => openAssignTaskModal() : null,
    }));
    return;
  }

  const start = (state.tskPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Task' }),
          el('th', { text: 'Store' }),
          el('th', { text: 'Assigned to' }),
          el('th', { text: 'Priority' }),
          el('th', { text: 'Due date' }),
          el('th', { text: 'Status' }),
          el('th', { text: 'Last update' }),
        ]),
      ]),
      el('tbody', {}, pageRows.map((t) => {
        const overdue = isOverdueTask(t);
        return el('tr', {
          className: `row-clickable${overdue ? ' row-overdue' : ''}`,
          onClick: () => openTaskDetailModal(t),
        }, [
          el('td', {}, [
            el('button', {
              type: 'button',
              className: 'link-btn',
              text: t.title,
              onClick: (e) => { e.stopPropagation(); openTaskDetailModal(t); },
            }),
            el('div', { className: 'row-meta mono', text: t.taskNumber }),
          ]),
          el('td', { text: storeNameById(t.storeId, t.storeName) }),
          el('td', {}, [
            el('div', { text: t.assigneeName || '—' }),
            el('div', { className: 'row-meta mono', text: t.assigneeEmployeeId || '' }),
          ]),
          el('td', {}, [
            el('span', { className: `status-text ${priorityClass(t.priority)}`, text: priorityLabel(t.priority) }),
          ]),
          el('td', {}, [
            el('span', {
              className: `mono${overdue ? ' overdue-text' : ''}`,
              text: overdue ? `${t.dueDate} (Overdue)` : t.dueDate,
            }),
          ]),
          el('td', {}, [
            el('span', { className: `status-text ${statusClass(t.status)}`, text: statusLabel(t.status) }),
          ]),
          el('td', {}, [
            el('div', { className: 'row-meta', text: formatTimestamp(t.updatedAt) }),
          ]),
        ]);
      })),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((t) => {
    const overdue = isOverdueTask(t);
    return el('div', {
      className: `mobile-row row-clickable${overdue ? ' row-overdue' : ''}`,
      onClick: () => openTaskDetailModal(t),
    }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: t.title }),
          el('div', { className: 'row-meta mono', text: `${t.taskNumber} · ${storeNameById(t.storeId, t.storeName)}` }),
        ]),
        el('span', { className: `status-text ${statusClass(t.status)}`, text: statusLabel(t.status) }),
      ]),
      el('div', { className: 'row-meta' }, [
        el('span', { text: `${t.assigneeName || '—'} · ${priorityLabel(t.priority)} · Due ` }),
        el('span', { className: `mono${overdue ? ' overdue-text' : ''}`, text: overdue ? `${t.dueDate} (Overdue)` : t.dueDate }),
      ]),
    ]);
  })));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.tskPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.tskPage = next;
      renderTasksList();
    },
  }));
}

function renderMyWorkView() {
  const wrap = el('div');
  wrap.appendChild(starterTierPhase2Notice());

  const kpiHost = el('div', { id: 'mywork-kpis' });
  wrap.appendChild(kpiHost);

  const searchIn = el('input', {
    className: 'input',
    type: 'search',
    placeholder: 'Search assigned tickets or tasks...',
    value: state.workSearch,
    onInput: (e) => {
      state.workSearch = e.target.value;
      state.workPage = 1;
      renderMyWorkContent();
    },
  });

  const typeSel = el('select', {
    className: 'select',
    'aria-label': 'Filter by work type',
    onChange: (e) => {
      state.workTypeFilter = e.target.value;
      state.workPage = 1;
      renderMyWorkContent();
    },
  }, [
    el('option', { value: 'all', selected: state.workTypeFilter === 'all', text: 'Tickets & Tasks' }),
    el('option', { value: 'ticket', selected: state.workTypeFilter === 'ticket', text: 'Tickets only' }),
    el('option', { value: 'task', selected: state.workTypeFilter === 'task', text: 'Tasks only' }),
  ]);

  const statusSel = el('select', {
    className: 'select',
    'aria-label': 'Filter by status',
    onChange: (e) => {
      state.workStatusFilter = e.target.value;
      state.workPage = 1;
      renderMyWorkContent();
    },
  }, [
    el('option', { value: 'all', text: 'All statuses' }),
    ...TICKET_STATUSES.map((s) => el('option', { value: s.value, selected: state.workStatusFilter === s.value, text: s.label })),
  ]);

  const prioSel = el('select', {
    className: 'select',
    'aria-label': 'Filter by priority',
    onChange: (e) => {
      state.workPriorityFilter = e.target.value;
      state.workPage = 1;
      renderMyWorkContent();
    },
  }, [
    el('option', { value: 'all', text: 'All priorities' }),
    ...PRIORITIES.map((p) => el('option', { value: p.value, selected: state.workPriorityFilter === p.value, text: p.label })),
  ]);

  wrap.appendChild(el('div', { className: 'filter-grid', style: 'grid-template-columns:repeat(auto-fit,minmax(160px,1fr));' }, [
    searchIn,
    typeSel,
    statusSel,
    prioSel,
  ]));

  const panel = el('section', { className: 'panel', id: 'mywork-panel' });
  wrap.appendChild(panel);
  renderMyWorkContent(kpiHost, panel);
  return wrap;
}

function renderMyWorkContent(kpiHostEl = null, panelEl = null) {
  const kpiHost = kpiHostEl || document.getElementById('mywork-kpis');
  const panel = panelEl || document.getElementById('mywork-panel');
  if (!panel) return;

  const uid = state.profile.uid;
  const assignedTickets = state.tickets
    .filter((t) => t.assigneeUid === uid)
    .map((t) => ({ itemType: 'ticket', id: t.id, number: t.ticketNumber, raw: t, overdue: false, storeName: t.storeName, title: t.title, priority: t.priority, status: t.status, updatedAt: t.updatedAt }));
  const assignedTasks = state.tasks
    .filter((t) => t.assigneeUid === uid)
    .map((t) => ({ itemType: 'task', id: t.id, number: t.taskNumber, raw: t, overdue: isOverdueTask(t), dueDate: t.dueDate, storeName: t.storeName, title: t.title, priority: t.priority, status: t.status, updatedAt: t.updatedAt }));

  const combined = [...assignedTasks, ...assignedTickets].sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    const at = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
    const bt = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
    return bt - at;
  });

  if (kpiHost) {
    clearNode(kpiHost);
    const activeCount = combined.filter((i) => i.status !== 'done' && i.status !== 'closed').length;
    const overdueCount = combined.filter((i) => i.overdue).length;
    const doneCount = combined.filter((i) => i.status === 'done' || i.status === 'closed').length;
    kpiHost.appendChild(el('section', { className: 'kpi-grid-3' }, [
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: 'Active assigned' }),
        el('div', { className: 'kpi-value', text: String(activeCount) }),
        el('div', { className: 'kpi-sub', text: 'Tickets & tasks assigned to you' }),
      ]),
      el('div', { className: `kpi-card${overdueCount > 0 ? ' kpi-danger' : ''}` }, [
        el('div', { className: 'kpi-label', text: 'Overdue tasks' }),
        el('div', { className: 'kpi-value', text: String(overdueCount) }),
        el('div', { className: 'kpi-sub', text: overdueCount > 0 ? 'Needs immediate attention' : 'All due dates on track' }),
      ]),
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: 'Done / Closed' }),
        el('div', { className: 'kpi-value', text: String(doneCount) }),
        el('div', { className: 'kpi-sub', text: 'Completed items' }),
      ]),
    ]));
  }

  clearNode(panel);
  const q = state.workSearch.trim().toLowerCase();
  const filtered = combined.filter((item) => {
    if (state.workTypeFilter !== 'all' && item.itemType !== state.workTypeFilter) return false;
    if (state.workStatusFilter !== 'all' && item.status !== state.workStatusFilter) return false;
    if (state.workPriorityFilter !== 'all' && item.priority !== state.workPriorityFilter) return false;
    if (!q) return true;
    return `${item.number} ${item.title} ${item.storeName} ${item.itemType}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    panel.appendChild(renderEmptyState({
      title: combined.length === 0 ? 'No work assigned to you yet' : 'No matching assigned work',
      description: combined.length === 0
        ? 'Maintenance tickets and tasks assigned to you — including from other stores — will appear here live.'
        : 'Try clearing your search or status filter.',
    }));
    return;
  }

  const start = (state.workPage - 1) * LIMITS.pageSize;
  const pageRows = filtered.slice(start, start + LIMITS.pageSize);

  const openItem = (item) => {
    if (item.itemType === 'ticket') openTicketDetailModal(item.raw);
    else openTaskDetailModal(item.raw);
  };

  panel.appendChild(el('div', { className: 'table-wrap desktop-table-only' }, [
    el('table', { className: 'data-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Item' }),
          el('th', { text: 'Type' }),
          el('th', { text: 'Store' }),
          el('th', { text: 'Priority' }),
          el('th', { text: 'Due date' }),
          el('th', { text: 'Status' }),
        ]),
      ]),
      el('tbody', {}, pageRows.map((item) =>
        el('tr', {
          className: `row-clickable${item.overdue ? ' row-overdue' : ''}`,
          onClick: () => openItem(item),
        }, [
          el('td', {}, [
            el('button', {
              type: 'button',
              className: 'link-btn',
              text: item.title,
              onClick: (e) => { e.stopPropagation(); openItem(item); },
            }),
            el('div', { className: 'row-meta mono', text: item.number }),
          ]),
          el('td', { text: item.itemType === 'ticket' ? 'Ticket' : 'Task' }),
          el('td', { text: storeNameById(item.raw.storeId, item.storeName) }),
          el('td', {}, [
            el('span', { className: `status-text ${priorityClass(item.priority)}`, text: priorityLabel(item.priority) }),
          ]),
          el('td', {}, [
            item.itemType === 'task'
              ? el('span', {
                  className: `mono${item.overdue ? ' overdue-text' : ''}`,
                  text: item.overdue ? `${item.dueDate} (Overdue)` : item.dueDate,
                })
              : el('span', { className: 'row-meta', text: '—' }),
          ]),
          el('td', {}, [
            el('span', { className: `status-text ${statusClass(item.status)}`, text: statusLabel(item.status) }),
          ]),
        ])
      )),
    ]),
  ]));

  panel.appendChild(el('div', { className: 'mobile-list mobile-list-only' }, pageRows.map((item) =>
    el('div', {
      className: `mobile-row row-clickable${item.overdue ? ' row-overdue' : ''}`,
      onClick: () => openItem(item),
    }, [
      el('div', { className: 'mobile-row-top' }, [
        el('div', {}, [
          el('div', { className: 'row-primary', text: item.title }),
          el('div', { className: 'row-meta mono', text: `${item.itemType === 'ticket' ? 'Ticket' : 'Task'} · ${item.number} · ${storeNameById(item.raw.storeId, item.storeName)}` }),
        ]),
        el('span', { className: `status-text ${statusClass(item.status)}`, text: statusLabel(item.status) }),
      ]),
      el('div', { className: 'row-meta' }, [
        el('span', { text: `${priorityLabel(item.priority)} priority` }),
        item.itemType === 'task'
          ? el('span', { className: `mono${item.overdue ? ' overdue-text' : ''}`, text: ` · Due ${item.dueDate}${item.overdue ? ' (Overdue)' : ''}` })
          : null,
      ]),
    ])
  )));

  panel.appendChild(renderPaginationBar({
    total: filtered.length,
    page: state.workPage,
    pageSize: LIMITS.pageSize,
    onPage: (next) => {
      state.workPage = next;
      renderMyWorkContent();
    },
  }));
}

async function openNewTicketModal() {
  const activeStores = state.stores.filter((s) => s.active);
  if (activeStores.length === 0) {
    showToast('No active stores are available to raise a ticket against.', 'error');
    return;
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const storeSel = el('select', { className: 'select', required: true }, activeStores.map((s) =>
    el('option', { value: s.storeId || s.id, text: `${s.name} (${storeTypeLabel(s.type)})` })
  ));
  const titleIn = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: LIMITS.titleMax,
    placeholder: 'e.g. Walk-in cooler temperature alarm',
  });
  const catSel = el('select', { className: 'select' }, TICKET_CATEGORIES.map((c) =>
    el('option', { value: c.value, text: c.label })
  ));
  const prioSel = el('select', { className: 'select' }, PRIORITIES.map((p) =>
    el('option', { value: p.value, selected: p.value === 'medium', text: p.label })
  ));
  const descIn = el('textarea', {
    className: 'textarea',
    required: true,
    maxLength: LIMITS.descriptionMax,
    placeholder: 'Describe what is broken, exact location in the store, and any safety concern.',
  });

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Store' }), storeSel]),
    el('div', { className: 'field' }, [el('label', { text: 'Title' }), titleIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Category' }), catSel]),
      el('div', { className: 'field' }, [el('label', { text: 'Priority' }), prioSel]),
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Description' }), descIn]),
    el('p', { className: 'field-hint', style: 'margin:0;', text: 'Ticket number, reporter, date, and Open status are recorded automatically. Admins are notified immediately.' }),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Submit Ticket',
    onClick: async () => {
      errorBox.hidden = true;
      const storeObj = activeStores.find((s) => (s.storeId || s.id) === storeSel.value);
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting...';
      try {
        const res = await createTicket(state.profile, storeObj, {
          title: titleIn.value,
          description: descIn.value,
          category: catSel.value,
          priority: prioSel.value,
        });
        closeModal();
        showToast(`Ticket ${res.ticketNumber} submitted.`, 'ok');
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to submit ticket.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit Ticket';
      }
    },
  });

  openModal({
    title: 'New Maintenance Ticket',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

async function openAssignTaskModal() {
  if (!isAdmin()) return;
  let activeStores = state.stores.filter((s) => s.active);
  let staffList = state.assignableStaff;
  if (activeStores.length === 0 || staffList.length === 0) {
    try {
      const [stores, staff] = await Promise.all([listStores(state.profile), listActiveStaffForAssign()]);
      state.stores = stores;
      state.assignableStaff = staff;
      activeStores = stores.filter((s) => s.active);
      staffList = staff;
    } catch (err) {
      showToast(err?.friendlyMessage || 'Unable to load stores or active staff.', 'error');
      return;
    }
  }
  if (activeStores.length === 0) {
    showToast('Add an active store before assigning a task.', 'error');
    return;
  }
  if (staffList.length === 0) {
    showToast('Add an active employee before assigning a task.', 'error');
    return;
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const titleIn = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: LIMITS.titleMax,
    placeholder: 'e.g. Audit cooler shelf labels',
  });
  const storeSel = el('select', { className: 'select', required: true }, activeStores.map((s) =>
    el('option', { value: s.storeId || s.id, text: `${s.name} (${storeTypeLabel(s.type)})` })
  ));
  const empSel = el('select', { className: 'select', required: true }, staffList.map((u) =>
    el('option', {
      value: u.uid || u.id,
      text: `${u.name} (${u.employeeId}) · ${u.role === 'admin' ? 'Admin' : u.jobRole}`,
    })
  ));
  const prioSel = el('select', { className: 'select' }, PRIORITIES.map((p) =>
    el('option', { value: p.value, selected: p.value === 'medium', text: p.label })
  ));
  const dueIn = el('input', {
    className: 'input',
    type: 'date',
    required: true,
    value: todayIso(),
  });
  const descIn = el('textarea', {
    className: 'textarea',
    maxLength: LIMITS.descriptionMax,
    placeholder: 'Optional instructions or checklist details for the assignee.',
  });

  let submitBtn = null;
  const body = el('form', {
    className: 'form-stack',
    onSubmit: (e) => { e.preventDefault(); if (submitBtn && !submitBtn.disabled) submitBtn.click(); },
  }, [
    errorBox,
    el('div', { className: 'field' }, [el('label', { text: 'Task title' }), titleIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Store' }), storeSel]),
      el('div', { className: 'field' }, [el('label', { text: 'Assign to (any active employee)' }), empSel]),
    ]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Priority' }), prioSel]),
      el('div', { className: 'field' }, [el('label', { text: 'Due date' }), dueIn]),
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Description' }), descIn]),
  ]);

  submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Assign Task',
    onClick: async () => {
      errorBox.hidden = true;
      const storeObj = activeStores.find((s) => (s.storeId || s.id) === storeSel.value);
      const assigneeObj = staffList.find((u) => (u.uid || u.id) === empSel.value);
      submitBtn.disabled = true;
      submitBtn.textContent = 'Assigning...';
      try {
        const res = await createTask(state.profile, storeObj, assigneeObj, {
          title: titleIn.value,
          description: descIn.value,
          priority: prioSel.value,
          dueDate: dueIn.value,
        });
        closeModal();
        showToast(`Task ${res.taskNumber} assigned to ${assigneeObj.name}.`, 'ok');
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to assign task.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Assign Task';
      }
    },
  });

  openModal({
    title: 'Assign Task',
    body,
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal }),
      submitBtn,
    ],
  });
}

function renderHistoryTimelineNode(hostEl, entries) {
  clearNode(hostEl);
  if (!entries || entries.length === 0) {
    hostEl.appendChild(el('p', { className: 'field-hint', style: 'margin:0;', text: 'No history entries yet.' }));
    return;
  }
  hostEl.appendChild(el('div', { className: 'timeline' }, entries.map((h) => {
    const transitionText = h.fromStatus && h.toStatus && h.fromStatus !== h.toStatus
      ? `${statusLabel(h.fromStatus)} → ${statusLabel(h.toStatus)}`
      : h.action.replace('_', ' ');
    return el('div', { className: 'timeline-entry' }, [
      el('div', { className: 'timeline-head' }, [
        el('span', { className: 'timeline-action', text: `${h.actorName || 'User'} (${h.actorEmployeeId || ''}) · ${transitionText}` }),
        el('span', { className: 'timeline-time mono', text: formatTimestamp(h.timestamp) }),
      ]),
      h.note ? el('div', { className: 'timeline-note', text: h.note }) : null,
    ]);
  })));
}

async function openTicketDetailModal(ticket) {
  stopModalHistoryListener();
  const isAdm = isAdmin();
  const isAssignee = ticket.assigneeUid === state.profile.uid;
  const canUpdate = isAdm || (isAssignee && ticket.status !== 'closed');

  if (isAdm && state.assignableStaff.length === 0) {
    try {
      state.assignableStaff = await listActiveStaffForAssign();
    } catch {
      // non-blocking
    }
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const historyHost = el('div', {}, [el('p', { className: 'field-hint', style: 'margin:0;', text: 'Loading live history...' })]);

  const metaGrid = el('div', { className: 'detail-meta-grid' }, [
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Store' }), el('div', { className: 'detail-meta-value', text: storeNameById(ticket.storeId, ticket.storeName) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Status' }), el('div', { className: `detail-meta-value ${statusClass(ticket.status)}`, text: statusLabel(ticket.status) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Priority' }), el('div', { className: `detail-meta-value ${priorityClass(ticket.priority)}`, text: priorityLabel(ticket.priority) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Category' }), el('div', { className: 'detail-meta-value', text: ticketCategoryLabel(ticket.category) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Raised by' }), el('div', { className: 'detail-meta-value', text: `${ticket.raisedByName || '—'} (${ticket.raisedByEmployeeId || ''})` })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Assigned to' }), el('div', { className: 'detail-meta-value', text: ticket.assigneeName ? `${ticket.assigneeName} (${ticket.assigneeEmployeeId || ''})` : 'Unassigned' })]),
  ]);

  const sections = [
    errorBox,
    metaGrid,
    el('div', { className: 'detail-section' }, [
      el('h4', { text: 'Description' }),
      el('p', { style: 'margin:0;white-space:pre-wrap;color:var(--ink-secondary);font-size:14px;', text: ticket.description }),
    ]),
  ];

  // Admin Assign / Reassign section (across ALL active employees of ANY store)
  if (isAdm) {
    const staffOpts = state.assignableStaff;
    const assignSel = el('select', { className: 'select' }, [
      el('option', { value: '', text: 'Select active employee...' }),
      ...staffOpts.map((u) =>
        el('option', {
          value: u.uid || u.id,
          selected: (u.uid || u.id) === ticket.assigneeUid,
          text: `${u.name} (${u.employeeId}) · ${u.role === 'admin' ? 'Admin' : u.jobRole}`,
        })
      ),
    ]);
    const assignNoteIn = el('input', { className: 'input', type: 'text', maxLength: LIMITS.historyNoteMax, placeholder: 'Optional note for assignee' });
    const assignBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: ticket.assigneeUid ? 'Reassign' : 'Assign',
      onClick: async () => {
        errorBox.hidden = true;
        const emp = staffOpts.find((u) => (u.uid || u.id) === assignSel.value);
        if (!emp) {
          errorBox.textContent = 'Select an active employee first.';
          errorBox.hidden = false;
          return;
        }
        assignBtn.disabled = true;
        try {
          await assignOrReassignTicket(state.profile, ticket.id, emp, assignNoteIn.value);
          showToast(`Ticket assigned to ${emp.name}.`, 'ok');
          const fresh = await getTicketById(ticket.id);
          if (fresh) openTicketDetailModal(fresh);
          else closeModal();
        } catch (err) {
          errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to assign ticket.';
          errorBox.hidden = false;
          assignBtn.disabled = false;
        }
      },
    });
    sections.push(el('div', { className: 'detail-section' }, [
      el('h4', { text: ticket.assigneeUid ? 'Reassign ticket (any store)' : 'Assign ticket (any store)' }),
      assignSel,
      assignNoteIn,
      el('div', { className: 'detail-actions-row' }, [assignBtn]),
    ]));
  }

  // Status & Progress Note section
  if (canUpdate) {
    const allowedNext = isAdm
      ? (ALLOWED_ADMIN_TICKET_TRANSITIONS[ticket.status] || []).filter((s) => (s === 'open' ? true : Boolean(ticket.assigneeUid)))
      : (ALLOWED_ASSIGNEE_TRANSITIONS[ticket.status] || []);
    const noteIn = el('textarea', {
      className: 'textarea',
      maxLength: LIMITS.historyNoteMax,
      placeholder: 'Add a progress note (recorded in history with your name and timestamp)...',
    });
    const prioSel = isAdm
      ? el('select', { className: 'select', style: 'max-width:180px;' }, PRIORITIES.map((p) =>
          el('option', { value: p.value, selected: p.value === ticket.priority, text: `Priority: ${p.label}` })
        ))
      : null;

    const runUpdate = async (targetStatus = '', btn = null) => {
      errorBox.hidden = true;
      if (btn) btn.disabled = true;
      try {
        await updateTicketProgress(state.profile, ticket.id, {
          nextStatus: targetStatus,
          note: noteIn.value,
          priority: prioSel ? prioSel.value : '',
        });
        showToast('Ticket updated.', 'ok');
        const fresh = await getTicketById(ticket.id);
        if (fresh) openTicketDetailModal(fresh);
        else closeModal();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to update ticket.';
        errorBox.hidden = false;
        if (btn) btn.disabled = false;
      }
    };

    const actionBtns = [
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Save Note / Update',
        onClick: (e) => runUpdate('', e.currentTarget),
      }),
      ...allowedNext.map((st) => {
        const label = ticket.status === 'closed'
          ? `Reopen as ${statusLabel(st)}`
          : st === 'closed'
            ? 'Close Ticket'
            : `Move to ${statusLabel(st)}`;
        return el('button', {
          type: 'button',
          className: `btn ${st === 'done' || st === 'closed' ? 'btn-primary' : 'btn-secondary'} btn-sm`,
          text: label,
          onClick: (e) => runUpdate(st, e.currentTarget),
        });
      }),
    ];

    sections.push(el('div', { className: 'detail-section' }, [
      el('h4', { text: 'Progress note & status' }),
      prioSel,
      noteIn,
      el('div', { className: 'detail-actions-row' }, actionBtns),
    ]));
  } else if (ticket.status === 'closed') {
    sections.push(el('div', { className: 'callout' }, [
      el('span', { text: 'This ticket is closed. Only an admin can reopen it.' }),
    ]));
  }

  sections.push(el('div', { className: 'detail-section' }, [
    el('h4', { text: 'History (live)' }),
    historyHost,
  ]));

  openModal({
    title: `${ticket.ticketNumber} · ${ticket.title}`,
    body: el('div', { className: 'form-stack' }, sections),
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Close', onClick: closeModal }),
    ],
    onClose: stopModalHistoryListener,
  });

  unsubModalHistory = subscribeItemHistory(
    'maintenanceTickets',
    ticket.id,
    (entries) => renderHistoryTimelineNode(historyHost, entries),
    (err) => {
      clearNode(historyHost);
      historyHost.appendChild(el('p', { className: 'field-hint', style: 'margin:0;color:var(--danger);', text: err?.message || 'Unable to load history.' }));
    }
  );
}

async function openTaskDetailModal(task) {
  stopModalHistoryListener();
  const isAdm = isAdmin();
  const isAssignee = task.assigneeUid === state.profile.uid;
  const canUpdate = isAdm || (isAssignee && task.status !== 'closed');
  const overdue = isOverdueTask(task);

  if (isAdm && state.assignableStaff.length === 0) {
    try {
      state.assignableStaff = await listActiveStaffForAssign();
    } catch {
      // non-blocking
    }
  }

  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const historyHost = el('div', {}, [el('p', { className: 'field-hint', style: 'margin:0;', text: 'Loading live history...' })]);

  const metaGrid = el('div', { className: 'detail-meta-grid' }, [
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Store' }), el('div', { className: 'detail-meta-value', text: storeNameById(task.storeId, task.storeName) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Status' }), el('div', { className: `detail-meta-value ${statusClass(task.status)}`, text: statusLabel(task.status) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Priority' }), el('div', { className: `detail-meta-value ${priorityClass(task.priority)}`, text: priorityLabel(task.priority) })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Due date' }), el('div', { className: `detail-meta-value mono${overdue ? ' overdue-text' : ''}`, text: overdue ? `${task.dueDate} (Overdue)` : task.dueDate })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Assigned by' }), el('div', { className: 'detail-meta-value', text: `${task.createdByName || '—'} (${task.createdByEmployeeId || ''})` })]),
    el('div', {}, [el('div', { className: 'detail-meta-label', text: 'Assigned to' }), el('div', { className: 'detail-meta-value', text: `${task.assigneeName || '—'} (${task.assigneeEmployeeId || ''})` })]),
  ]);

  const sections = [
    errorBox,
    metaGrid,
    task.description
      ? el('div', { className: 'detail-section' }, [
          el('h4', { text: 'Instructions' }),
          el('p', { style: 'margin:0;white-space:pre-wrap;color:var(--ink-secondary);font-size:14px;', text: task.description }),
        ])
      : null,
  ].filter(Boolean);

  if (canUpdate) {
    const allowedNext = isAdm
      ? (ALLOWED_ADMIN_TASK_TRANSITIONS[task.status] || [])
      : (ALLOWED_ASSIGNEE_TRANSITIONS[task.status] || []);

    const reassignSel = isAdm
      ? el('select', { className: 'select' }, state.assignableStaff.map((u) =>
          el('option', {
            value: u.uid || u.id,
            selected: (u.uid || u.id) === task.assigneeUid,
            text: `${u.name} (${u.employeeId})`,
          })
        ))
      : null;
    const prioSel = isAdm
      ? el('select', { className: 'select' }, PRIORITIES.map((p) =>
          el('option', { value: p.value, selected: p.value === task.priority, text: p.label })
        ))
      : null;
    const dueIn = isAdm
      ? el('input', { className: 'input', type: 'date', value: task.dueDate })
      : null;

    const noteIn = el('textarea', {
      className: 'textarea',
      maxLength: LIMITS.historyNoteMax,
      placeholder: 'Add a progress note (recorded in history with your name and timestamp)...',
    });

    const runUpdate = async (targetStatus = '', btn = null) => {
      errorBox.hidden = true;
      if (btn) btn.disabled = true;
      const emp = reassignSel ? state.assignableStaff.find((u) => (u.uid || u.id) === reassignSel.value) : null;
      try {
        await updateTaskProgress(state.profile, task.id, {
          nextStatus: targetStatus,
          note: noteIn.value,
          assigneeObj: emp,
          priority: prioSel ? prioSel.value : '',
          dueDate: dueIn ? dueIn.value : '',
        });
        showToast('Task updated.', 'ok');
        const fresh = await getTaskById(task.id);
        if (fresh) openTaskDetailModal(fresh);
        else closeModal();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Unable to update task.';
        errorBox.hidden = false;
        if (btn) btn.disabled = false;
      }
    };

    const actionBtns = [
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Save Note / Update',
        onClick: (e) => runUpdate('', e.currentTarget),
      }),
      ...allowedNext.map((st) => {
        const label = task.status === 'closed'
          ? 'Reopen Task'
          : st === 'closed'
            ? 'Close Task'
            : `Move to ${statusLabel(st)}`;
        return el('button', {
          type: 'button',
          className: `btn ${st === 'done' || st === 'closed' ? 'btn-primary' : 'btn-secondary'} btn-sm`,
          text: label,
          onClick: (e) => runUpdate(st, e.currentTarget),
        });
      }),
    ];

    sections.push(el('div', { className: 'detail-section' }, [
      el('h4', { text: isAdm ? 'Update task, reassign & status' : 'Progress note & status' }),
      isAdm
        ? el('div', { className: 'form-grid-2' }, [
            el('div', { className: 'field' }, [el('label', { text: 'Assignee' }), reassignSel]),
            el('div', { className: 'field' }, [el('label', { text: 'Priority' }), prioSel]),
          ])
        : null,
      isAdm ? el('div', { className: 'field' }, [el('label', { text: 'Due date' }), dueIn]) : null,
      noteIn,
      el('div', { className: 'detail-actions-row' }, actionBtns),
    ]));
  } else if (task.status === 'closed') {
    sections.push(el('div', { className: 'callout' }, [
      el('span', { text: 'This task is closed. Only an admin can reopen it.' }),
    ]));
  }

  sections.push(el('div', { className: 'detail-section' }, [
    el('h4', { text: 'History (live)' }),
    historyHost,
  ]));

  openModal({
    title: `${task.taskNumber} · ${task.title}`,
    body: el('div', { className: 'form-stack' }, sections),
    footerButtons: [
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'Close', onClick: closeModal }),
    ],
    onClose: stopModalHistoryListener,
  });

  unsubModalHistory = subscribeItemHistory(
    'tasks',
    task.id,
    (entries) => renderHistoryTimelineNode(historyHost, entries),
    (err) => {
      clearNode(historyHost);
      historyHost.appendChild(el('p', { className: 'field-hint', style: 'margin:0;color:var(--danger);', text: err?.message || 'Unable to load history.' }));
    }
  );
}

// ---------------------------------------------------------------------------
// App Boot
// ---------------------------------------------------------------------------
async function boot() {
  initPWA();
  subscribePWA(() => {
    if (state.authReady) renderApp();
  });

  try {
    const { auth, capabilities } = await initFirebase();
    state.capabilities = capabilities;

    onAuthStateChanged(auth, async (user) => {
      if (skipNextAuthLoad) return;
      state.firebaseUser = user;

      if (!user) {
        stopNotifListener();
        stopViewListeners();
        stopModalHistoryListener();
        state.profile = null;
        state.stores = [];
        state.users = [];
        state.inventory = [];
        state.expenses = [];
        state.auditLogs = [];
        state.notifications = [];
        state.tickets = [];
        state.tasks = [];
        state.assignableStaff = [];
        state.bootstrapInitialized = await checkBootstrapInitialized();
        state.authReady = true;
        renderAuthScreen();
        return;
      }

      try {
        let profile = await fetchUserProfile(user.uid);
        if (!profile && user.emailVerified && user.email?.toLowerCase() === 'backdoor7prize@gmail.com') {
          profile = await ensureOwnerGoogleProfile(user);
        }
        state.profile = profile;
      } catch (err) {
        state.profile = null;
        showToast(err?.friendlyMessage || 'Unable to load user profile.', 'error');
      }
      state.authReady = true;
      state.currentView = 'dashboard';
      if (state.profile?.active === true) {
        startNotificationsListener();
      } else {
        stopNotifListener();
      }
      renderApp();
      if (state.profile?.active === true) {
        loadCurrentViewData();
      }
    });
  } catch (err) {
    clearNode(rootEl);
    rootEl.className = 'app-boot';
    rootEl.appendChild(el('div', { className: 'auth-card' }, [
      el('h2', { text: 'Unable to start StoreOps' }),
      el('p', { className: 'auth-subtitle', text: err?.message || 'Check Firebase configuration and try again.' }),
    ]));
  }
}

boot();
