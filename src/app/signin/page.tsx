import { redirect } from "next/navigation";

import { SignInScreen } from "@/components/sign-in-screen";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  if (!isSupabaseConfigured()) {
    redirect("/projects");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    redirect("/projects");
  }

  return <SignInScreen />;
}
