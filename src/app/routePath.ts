/**
 * The in-app path of an address. The public site lives under a folder ("/candef/"), so code that
 * runs before the router must not compare `location.pathname` with "/" directly.
 */
export function routePath(pathname: string, base: string = import.meta.env.BASE_URL): string {
  const prefix = base.replace(/\/$/, "");
  if (!prefix) return pathname;
  if (pathname === prefix) return "/";
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
}
