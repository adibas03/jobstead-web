const trim = (s: string | undefined) => (s ?? '').replace(/\/+$/, '');

export const PROXY_URL = trim(import.meta.env.PUBLIC_PROXY_URL);
export const COUNTERS_URL = trim(import.meta.env.PUBLIC_COUNTERS_URL);
export const REPO_URL = import.meta.env.PUBLIC_REPO_URL || 'https://github.com/adibas03/jobstead';
export const WEB_REPO_URL = import.meta.env.PUBLIC_WEB_REPO_URL || 'https://github.com/adibas03/jobstead-web';
export const PRIVACY_URL = `${WEB_REPO_URL}/blob/master/PRIVACY.md`;
export const BLANK_FILE_URL = `${REPO_URL}/blob/master/Jobstead.md`;
export const THEME_DEFAULT = import.meta.env.PUBLIC_THEME_DEFAULT || 'system';
