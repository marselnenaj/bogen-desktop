// Re-exported from the shared desktop policy so macOS and Windows never drift.
export {
  ALLOW_WEBVIEW,
  decideNavigation,
  decidePermission,
  decideWindowOpen,
  editorOrigin,
  externalUrl,
  isEditorUrl,
  isShellUrl,
  SHELL_CSP,
  SHELL_ORIGIN,
  SHELL_SCHEME,
  type Navigation,
} from '../../../shared/src/policy.ts';
