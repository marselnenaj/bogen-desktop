export function installerConfig(o: {
  runtime: { appId: string; productName: string; executableName: string; electron: { version: string } };
  output: string;
  buildResources: string;
  icon: string;
  release?: boolean;
  flavor?: 'dev' | 'unsigned' | 'release' | 'store';
  store?: { identityName: string; publisher: string; publisherDisplayName: string };
  sign?: (task: { path: string }) => Promise<void>;
}): Record<string, unknown> & { win: Record<string, unknown>; nsis: Record<string, unknown>; fileAssociations: Record<string, unknown>[]; appx?: Record<string, unknown> };
export const INSTALLER_TARGETS: string[];
export const STORE_TARGETS: string[];
