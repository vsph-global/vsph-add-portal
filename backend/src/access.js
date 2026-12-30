// Product paths are owned by code, never passed by the browser or stored as arbitrary URLs.
export const destinations = Object.freeze({ crm: "/crm/v2/login", lms: "/lms/login" });

function authorizedFilter(user) {
  const base = { enabled: true, key: { in: Object.keys(destinations) } };
  if (!user.active) return null;
  if (user.role === "superadmin") return base;
  if (user.role === "admin" || user.role === "user")
    return { ...base, grants: { some: { userId: user.id } } };
  return null;
}
export async function allowedApplications(db,user) {
  const where = authorizedFilter(user);
  if (!where) return [];
  return db.application.findMany({ where, orderBy:{ key:"asc" },select:{key:true,name:true} });
}
export async function allowLaunch(db,user,key) {
  const where = authorizedFilter(user);
  if (!where || !Object.hasOwn(destinations,key)) return null;
  const app = await db.application.findFirst({ where: { ...where, key } });
  return app ? destinations[key] : null;
}
