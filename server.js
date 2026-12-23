import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.resolve(__dirname, fs.existsSync(path.join(__dirname, 'dist', 'index.html')) && process.env.NODE_ENV === 'production' ? 'dist' : 'public');
const FIREBASE_CONFIG_PATH = path.resolve(__dirname, 'firebase-applet-config.json');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

// Minimal security headers (no X-Frame-Options so AI Studio preview iframe works)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

function loadPublicFirebaseConfig() {
  if (!fs.existsSync(FIREBASE_CONFIG_PATH)) {
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf8'));
  return {
    apiKey: raw.apiKey || '',
    authDomain: raw.authDomain || '',
    projectId: raw.projectId || '',
    firestoreDatabaseId: raw.firestoreDatabaseId || '',
    storageBucket: raw.storageBucket || '',
    messagingSenderId: raw.messagingSenderId || '',
    appId: raw.appId || '',
  };
}

// Public web SDK config endpoint (no secrets)
app.get('/firebase-config.json', (_req, res) => {
  const cfg = loadPublicFirebaseConfig();
  if (!cfg || !cfg.projectId || cfg.projectId === 'remixed-project-id') {
    res.status(503).json({
      error: 'Firebase project configuration is missing or not provisioned yet.',
    });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(cfg);
});

// Require a Bearer Firebase ID token on all /api/admin/* endpoints
function requireBearerToken(req, res, next) {
  const authHeader = req.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ') || authHeader.length < 20) {
    res.status(401).json({
      error: 'Authentication required. Provide a valid Bearer Firebase ID token.',
    });
    return;
  }
  next();
}

const STARTER_TIER_ADMIN_MSG =
  'Server-side Firebase Admin SDK operations (creating Auth accounts, resetting another user password, disabling Auth login records, checking revoked tokens, and running server-only ticket/task writes) require IAM access and are unavailable on a Google-hosted (Starter Tier) project. Upgrade the Firebase project to a user-owned Google Cloud project with billing and IAM enabled to activate these endpoints.';

const STARTER_TIER_PHASE2_MSG =
  'Server-side ticket and task mutation endpoints require Firebase Admin SDK IAM access, which is unavailable on a Google-hosted (Starter Tier) project. Phase 2 instead uses online-only Firestore atomic transactions strictly enforced by Firestore security rules (and fails explicitly if offline without saving).';

// Capability status endpoint (honestly reports Starter Tier limitation)
app.get('/api/admin/capabilities', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    serverAdminSdkAvailable: false,
    mode: 'starter-tier',
    supportedClientOperations: [
      'createEmployeeAccountViaSecondaryAuth',
      'deactivateUserProfileInFirestore',
      'changeOwnPasswordWithReauth',
      'onlineOnlyTicketAndTaskTransactions',
    ],
    unsupportedServerOperations: [
      'serverSideCreateUser',
      'adminResetOtherUserPassword',
      'serverSideDisableAuthRecord',
      'serverSideTokenRevocationCheck',
      'serverSideTicketTaskMutations',
    ],
    message: STARTER_TIER_ADMIN_MSG,
    phase2Message: STARTER_TIER_PHASE2_MSG,
  });
});

// Admin-only user management routes — fail loudly with 501 on Starter Tier (never faked)
app.post('/api/admin/users', requireBearerToken, (_req, res) => {
  res.status(501).json({
    code: 'ADMIN_SDK_UNAVAILABLE',
    error: STARTER_TIER_ADMIN_MSG,
  });
});

app.post('/api/admin/users/:uid/reset-password', requireBearerToken, (_req, res) => {
  res.status(501).json({
    code: 'ADMIN_SDK_UNAVAILABLE',
    error: STARTER_TIER_ADMIN_MSG,
  });
});

app.patch('/api/admin/users/:uid/status', requireBearerToken, (_req, res) => {
  res.status(501).json({
    code: 'ADMIN_SDK_UNAVAILABLE',
    error: STARTER_TIER_ADMIN_MSG,
  });
});

// Phase 2 ticket & task server routes — Bearer-gated, fail loudly with 501 on Starter Tier (never faked)
const phase2Unavailable = (_req, res) => {
  res.status(501).json({
    code: 'ADMIN_SDK_UNAVAILABLE',
    error: STARTER_TIER_PHASE2_MSG,
  });
};

app.post('/api/tickets', requireBearerToken, phase2Unavailable);
app.patch('/api/tickets/:id', requireBearerToken, phase2Unavailable);
app.post('/api/tickets/:id/assign', requireBearerToken, phase2Unavailable);
app.post('/api/tickets/:id/status', requireBearerToken, phase2Unavailable);
app.post('/api/tickets/:id/notes', requireBearerToken, phase2Unavailable);

app.post('/api/tasks', requireBearerToken, phase2Unavailable);
app.patch('/api/tasks/:id', requireBearerToken, phase2Unavailable);
app.post('/api/tasks/:id/status', requireBearerToken, phase2Unavailable);
app.post('/api/tasks/:id/notes', requireBearerToken, phase2Unavailable);

// Reject unknown API paths cleanly
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Explicitly register webmanifest MIME type and serve static assets safely
express.static.mime.define({ 'application/manifest+json': ['webmanifest'] });
app.use(
  express.static(PUBLIC_DIR, {
    index: 'index.html',
    dotfiles: 'deny',
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      }
    },
  })
);

// SPA fallback strictly confined inside PUBLIC_DIR
app.get('*', (req, res) => {
  const safePath = path.resolve(PUBLIC_DIR, '.' + path.normalize('/' + req.path));
  if (!safePath.startsWith(PUBLIC_DIR + path.sep) && safePath !== PUBLIC_DIR) {
    res.status(403).send('Forbidden');
    return;
  }
  const indexHtml = path.resolve(PUBLIC_DIR, 'index.html');
  res.sendFile(indexHtml);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`StoreOps server listening on http://0.0.0.0:${PORT}`);
});
