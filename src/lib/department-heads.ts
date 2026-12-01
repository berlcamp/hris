import type { createAdminClient } from "@/lib/supabase/admin";
import { primaryRole, type RoleInput } from "@/lib/auth-helpers";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Employee ids currently assigned as head of any department
 * (`departments.head_employee_id`, managed on /admin/departments).
 */
export async function getDepartmentHeadEmployeeIds(
  supabase: AdminClient,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .schema("hris")
    .from("departments")
    .select("head_employee_id")
    .not("head_employee_id", "is", null);
  if (error) throw new Error(error.message);
  return new Set(
    (data ?? [])
      .map((d) => d.head_employee_id as string | null)
      .filter((id): id is string => !!id),
  );
}

/**
 * Department Admin accounts (plain or the composite Admin + Head) may not file
 * leave on behalf of a department head. Scoped by the PRIMARY role, like the
 * rest of leave filing: an HR Admin who also holds a dept-admin role is not
 * restricted.
 */
export function isLeaveFilingDeptAdmin(roles: RoleInput): boolean {
  const role = primaryRole(roles);
  return (
    role === "department_admin" ||
    role === "department_admin_and_department_head"
  );
}
