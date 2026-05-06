"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import {
  FREE_EMAIL_LIMIT_PER_PROJECT,
  FREE_PROJECT_LIMIT,
  buildProjectDraft,
} from "@/lib/mail-merge";
import {
  createLocalProject,
  getLocalProjectSummaries,
  getLocalStoreSnapshot,
  subscribeLocalStore,
} from "@/lib/local-mode";
import { createClient } from "@/lib/supabase/client";
import type { PlanTier, ProjectSummary } from "@/types/campaign";

import styles from "./projects-screen.module.css";

type SupabaseProjectsScreenProps = {
  mode: "supabase";
  plan: PlanTier;
  userId: string;
  userEmail: string;
  projects: ProjectSummary[];
};

type LocalProjectsScreenProps = {
  mode: "local";
};

type ProjectsScreenProps = SupabaseProjectsScreenProps | LocalProjectsScreenProps;

function formatProjectDate(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

export function ProjectsScreen(props: ProjectsScreenProps) {
  const router = useRouter();
  const [projectName, setProjectName] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");

  const localMode = props.mode === "local";
  const localStoreSnapshot = useSyncExternalStore(
    subscribeLocalStore,
    getLocalStoreSnapshot,
    () => "",
  );
  const localSummary = localMode ? getLocalProjectSummaries(localStoreSnapshot) : null;
  const plan = localMode ? "free" : props.plan;
  const userEmail = localMode ? localSummary?.userEmail || "Local mode" : props.userEmail;
  const projects = localMode ? localSummary?.projects ?? [] : props.projects;
  const canCreateMore = plan === "payg" || projects.length < FREE_PROJECT_LIMIT;
  const planLabel = plan === "payg" ? "Pay as you go" : "Free";
  const userLabel = localMode ? "Local" : userEmail;
  const limitLine =
    plan === "payg"
      ? `Unlimited projects, ${FREE_EMAIL_LIMIT_PER_PROJECT} rows per project`
      : `${projects.length}/${FREE_PROJECT_LIMIT} projects, ${FREE_EMAIL_LIMIT_PER_PROJECT} rows per project`;

  async function handleCreateProject() {
    if (!canCreateMore) {
      setStatus("Free limit reached");
      return;
    }

    setPending(true);
    setStatus("");

    if (localMode) {
      const name = projectName.trim() || `Project ${projects.length + 1}`;
      const projectId = createLocalProject(name);
      setPending(false);
      router.push(`/projects/${projectId}`);
      return;
    }

    const supabase = createClient();
    const name = projectName.trim() || `Project ${projects.length + 1}`;
    const draft = buildProjectDraft(name);

    const { data, error } = await supabase
      .from("projects")
      .insert({
        user_id: props.userId,
        name,
        subject: draft.subject,
        body: draft.body,
        columns: draft.columns,
        from_name: draft.fromName,
        reply_to: draft.replyTo,
        min_gap_seconds: draft.minGapSeconds,
      })
      .select("id")
      .single();

    setPending(false);

    if (error || !data) {
      setStatus("Create failed");
      return;
    }

    setProjectName("");
    router.push(`/projects/${data.id}`);
  }

  async function handleTopbarAction() {
    if (localMode) {
      router.refresh();
      return;
    }

    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/signin");
    router.refresh();
  }

  return (
    <main className={styles.shell}>
      <header className={styles.utilityBar}>
        <div className={styles.identity}>
          <p className={styles.eyebrow}>Relay</p>
        </div>

        <form
          className={styles.createBar}
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreateProject();
          }}
        >
          <input
            className={styles.input}
            value={projectName}
            placeholder="New project"
            onChange={(event) => setProjectName(event.target.value)}
          />
          <button
            className={styles.primaryButton}
            disabled={pending || !canCreateMore}
            type="submit"
          >
            {pending ? "Creating..." : "Create"}
          </button>
        </form>

        <div className={styles.account}>
          <div className={styles.accountMeta}>
            <span className={styles.accountTag}>{planLabel}</span>
            <span className={styles.accountValue}>{userLabel}</span>
          </div>
          <button
            className={styles.secondaryButton}
            type="button"
            onClick={() => void handleTopbarAction()}
          >
            {localMode ? "Refresh" : "Sign out"}
          </button>
        </div>
      </header>

      <section className={styles.main}>
        <div className={styles.mainHeader}>
          <div>
            <h1 className={styles.title}>Projects</h1>
            <p className={styles.limitLine}>{limitLine}</p>
          </div>
          {status ? <p className={styles.status}>{status}</p> : null}
        </div>

        <div className={styles.projectGrid}>
          {projects.length === 0 ? (
            <div className={styles.emptyState}>
              <strong>No projects</strong>
            </div>
          ) : null}

          {projects.map((project) => (
            <button
              className={styles.projectCard}
              key={project.id}
              type="button"
              onClick={() => router.push(`/projects/${project.id}`)}
            >
              <div className={styles.projectHeader}>
                <h2 className={styles.projectName}>{project.name}</h2>
                <span className={styles.projectDate}>{formatProjectDate(project.updatedAt)}</span>
              </div>

              <div className={styles.projectStats}>
                <span className={styles.projectStat}>
                  <strong>{project.total}</strong>
                  rows
                </span>
                <span className={styles.projectStat}>
                  <strong>{project.pending}</strong>
                  queued
                </span>
                <span className={styles.projectStat}>
                  <strong>{project.sent}</strong>
                  sent
                </span>
                {project.failed > 0 ? (
                  <span className={styles.failedStat}>
                    <strong>{project.failed}</strong>
                    failed
                  </span>
                ) : null}
              </div>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}
