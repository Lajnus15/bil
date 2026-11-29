import { isNative } from './native';

export const APP_VERSION = __APP_VERSION__;
export const APP_COMMIT = __APP_COMMIT__;

/** "1.1.3 (c2b3815) · Android-app" */
export function appVersionLabel() {
  return `${APP_VERSION}${APP_COMMIT ? ` (${APP_COMMIT})` : ''} · ${isNative ? 'Android-app' : 'webbversion'}`;
}
