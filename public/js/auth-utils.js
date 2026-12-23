import { EMPLOYEE_ID_REGEX, EMAIL_REGEX, LIMITS } from './schema.js';

export const STOREOPS_EMAIL_DOMAIN = 'storeops.local';

export function normalizeEmployeeId(raw) {
  return String(raw || '').trim().toUpperCase();
}

export function employeeIdToEmail(rawId) {
  const id = normalizeEmployeeId(rawId);
  if (!id) return '';
  return `${id.toLowerCase()}@${STOREOPS_EMAIL_DOMAIN}`;
}

export function validateEmployeeId(rawId) {
  const id = normalizeEmployeeId(rawId);
  if (id.length < LIMITS.employeeIdMin || id.length > LIMITS.employeeIdMax) {
    return { ok: false, error: `Employee ID must be ${LIMITS.employeeIdMin}–${LIMITS.employeeIdMax} characters.` };
  }
  if (!EMPLOYEE_ID_REGEX.test(id)) {
    return { ok: false, error: 'Employee ID can only contain letters, numbers, hyphens, and underscores.' };
  }
  const email = employeeIdToEmail(id);
  if (!EMAIL_REGEX.test(email)) {
    return { ok: false, error: 'Employee ID produces an invalid login address.' };
  }
  return { ok: true, id, email };
}

export function formatAuthError(err) {
  const code = err?.code || '';
  if (code === 'auth/operation-not-allowed') {
    return 'Email/Password sign-in is not enabled yet in Firebase Console. Open Authentication → Sign-in method and enable Email/Password.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Invalid Employee ID or password.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'That Employee ID is already registered.';
  }
  if (code === 'auth/weak-password') {
    return 'Password must be at least 6 characters (use 8+ characters for security).';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many failed attempts. Wait a few minutes and try again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while reaching Firebase Auth. Check your connection.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'For security, please confirm your current password and try again.';
  }
  return err?.message || 'Authentication failed. Please try again.';
}
