// Vulnerability-scanner probes (.env, .git, wp-admin, .php ...). Kritt serves none of these paths, so they get an
// empty 404 before any routing, auth or logging. Same pattern list as the nginx trap on the Harbor VMs (2026-11-17).
const DOTFILE = /\/\.(env|git|aws|ssh|svn|hg|ds_store|vscode|idea|htaccess|htpasswd|docker|npmrc|config|bash_history)/i;
const EXTENSION = /\.(php|asp|aspx|jsp|cgi|sql|bak|old|swp)$/i;
const KNOWN = /\/(wp-admin|wp-login|wp-content|wp-includes|xmlrpc|phpmyadmin|pma|cgi-bin|actuator|server-status|vendor\/phpunit|boaform|HNAP1)/i;

export function isScannerProbe(rawUrl: string | undefined): boolean {
  const path = (rawUrl || "/").split("?")[0];
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  if (/\/\.well-known\//i.test(decoded)) return false;
  return DOTFILE.test(decoded) || EXTENSION.test(decoded) || KNOWN.test(decoded);
}
