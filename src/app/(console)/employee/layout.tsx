import Shell from "@/components/console/Shell";
import { requireUser } from "@/lib/auth";
import { employeeNav } from "@/lib/console";
import { consoleChrome } from "@/lib/queries/common";

export const metadata = { title: "Employee console", robots: { index: false } };

export default async function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser("employee");
  const { count, latestId, olderProspects } = await consoleChrome(user.id, user.role);
  // New entries are always leads. Only people who still have earlier prospects see them, so nothing they were working on disappears.
  const nav = olderProspects ? [...employeeNav.slice(0, 2), { href: "/employee/prospects", label: "Old prospects", icon: "userPlus" }, ...employeeNav.slice(2)] : employeeNav;
  return (
    <Shell user={user} nav={nav} home="/employee" notifications={{ count, latestId, href: "/employee/notifications" }} quick={[
      { label: "Lead", href: "/employee/leads/new" },
      { label: "Sale", href: "/employee/sales/new" },
    ]}>
      {children}
    </Shell>
  );
}
