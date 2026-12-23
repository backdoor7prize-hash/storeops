// Canonical structured error handler aligned with Firebase integration guidelines

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let authRef = null;

export function bindAuthForErrors(authInstance) {
  authRef = authInstance;
}

export function handleFirestoreError(error, operationType, path = null) {
  const user = authRef?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    code: error?.code || null,
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo: (user?.providerData || []).map((provider) => ({
        providerId: provider.providerId || null,
        email: provider.email || null,
      })),
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  const wrapped = new Error(JSON.stringify(errInfo));
  wrapped.code = error?.code || null;
  wrapped.friendlyMessage = friendlyFirestoreMessage(error);
  throw wrapped;
}

export function friendlyFirestoreMessage(error) {
  let msg = '';
  let code = error?.code || '';
  if (error instanceof Error) {
    msg = error.message;
    try {
      const parsed = JSON.parse(msg);
      code = parsed.code || code;
      msg = parsed.error || msg;
    } catch {
      // plain error string
    }
  }
  if (code === 'permission-denied' || msg.includes('Missing or insufficient permissions')) {
    return 'Access denied by Firestore security rules for your role, store assignment, or account status.';
  }
  if (code === 'failed-precondition' || msg.includes('requires an index')) {
    return 'This query requires a Firestore index that has not been created yet.';
  }
  if (code === 'unavailable' || msg.includes('the client is offline')) {
    return 'Unable to reach Cloud Firestore right now. Check your connection or cached state.';
  }
  if (msg.includes('Quota exceeded')) {
    return 'Daily Firestore free-tier quota exceeded. Quota resets at midnight Pacific time.';
  }
  return msg || 'Database operation failed.';
}
