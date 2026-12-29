// YARI — app version. Har release par yahan version badhao
// (semver: MAJOR.MINOR.PATCH) aur root ki version.json me bhi
// wahi likho — app version.json check karke user ko batata hai
// ki naya version aa gaya hai. sw.js ka SHELL_CACHE bhi saath
// me bump karna hai (README "Update & Rollback" dekho).

export const APP_VERSION = "2.6.0";
export const BUILD_DATE = "2026-12-29";

// "1.2.3" style compare: a > b ho to true.
export function isNewerVersion(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}
