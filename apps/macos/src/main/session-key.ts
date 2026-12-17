// Re-exported from the shared desktop session-key module so macOS and Windows never drift.
export {
  authHeader,
  editorCookie,
  loadOrCreateKey,
  rotateKey,
  validKey,
  type KeyFs,
} from '../../../shared/src/session-key.ts';
