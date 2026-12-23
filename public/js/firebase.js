import {
  initializeApp,
  getApps,
  getApp,
  deleteApp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  createUserWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDocFromServer,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import { bindAuthForErrors } from './error-handler.js';

let app = null;
let auth = null;
let db = null;
let firebaseConfig = null;
let serverCapabilities = null;

export async function initFirebase() {
  if (app && auth && db) {
    return { app, auth, db, config: firebaseConfig, capabilities: serverCapabilities };
  }

  const [cfgRes, capRes] = await Promise.all([
    fetch('/firebase-config.json', { cache: 'no-store' }),
    fetch('/api/admin/capabilities', { cache: 'no-store' }).catch(() => null),
  ]);

  if (!cfgRes.ok) {
    throw new Error('Firebase configuration is unavailable. Please ensure Firebase is provisioned.');
  }
  firebaseConfig = await cfgRes.json();

  if (capRes && capRes.ok) {
    serverCapabilities = await capRes.json();
  } else {
    serverCapabilities = {
      serverAdminSdkAvailable: false,
      mode: 'starter-tier',
      message: 'Server-side Admin SDK user management is unavailable on Starter Tier.',
    };
  }

  app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  auth = getAuth(app);
  bindAuthForErrors(auth);

  // CRITICAL: Explicit firestoreDatabaseId + multi-tab IndexedDB offline persistence
  try {
    db = initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }

  // Startup connection validation
  testConnection();

  return { app, auth, db, config: firebaseConfig, capabilities: serverCapabilities };
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: client appears offline.');
    }
  }
}

export function getFirebase() {
  if (!app || !auth || !db) {
    throw new Error('Firebase has not been initialized yet.');
  }
  return { app, auth, db, config: firebaseConfig, capabilities: serverCapabilities };
}

/**
 * Creates a Firebase Auth account for a new employee without signing out
 * the currently authenticated admin by using a disposable secondary app instance.
 *
 * NOTE: Disabling the Auth login record or resetting another user's password
 * server-side requires the Firebase Admin SDK (user-owned project with IAM).
 */
export async function createSecondaryEmployeeAuthUser(email, password) {
  if (!firebaseConfig) {
    throw new Error('Firebase configuration is not loaded.');
  }
  const secondaryName = `employee-create-${Date.now()}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryName);
  try {
    const secondaryAuth = getAuth(secondaryApp);
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    const uid = cred.user.uid;
    await signOut(secondaryAuth);
    return uid;
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}
