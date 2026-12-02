import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/actions/auth-actions";
import { hasRole } from "@/lib/auth-helpers";
import { UserForm } from "@/components/forms/user-form";
import { getDepartments } from "@/lib/actions/user-actions";

export default async function NewUserPage() {
  const currentUser = await getCurrentUser();
  if (!currentUser) redirect("/login");
  if (!hasRole(currentUser.roles, "super_admin")) redirect("/dashboard");

  const departments = await getDepartments();

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Add New User</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Create a new user profile. They can sign in with this email via Google
          OAuth.
        </p>
      </div>

      <UserForm departments={departments ?? []} mode="create" />
    </div>
  );
}
