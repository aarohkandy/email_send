import { notFound } from "next/navigation";

import { ProjectWorkspace } from "@/components/project-workspace";
import { fetchProjectWorkspace } from "@/lib/server/projects";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

type ProjectPageProps = {
  params: Promise<{
    projectId: string;
  }>;
};

export default async function ProjectPage({ params }: ProjectPageProps) {
  if (!isSupabaseConfigured()) {
    const { projectId } = await params;
    return <ProjectWorkspace mode="local" projectId={projectId} />;
  }

  const { projectId } = await params;
  const workspace = await fetchProjectWorkspace(projectId);

  if (!workspace) {
    notFound();
  }

  return <ProjectWorkspace mode="supabase" workspace={workspace} />;
}
