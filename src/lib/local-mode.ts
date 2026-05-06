import { buildProjectDraft, buildProjectSummary } from "@/lib/mail-merge";
import type {
  PlanTier,
  ProjectRecord,
  ProjectSummary,
  ProjectWorkspaceData,
  RecipientView,
} from "@/types/campaign";

const STORAGE_KEY = "relay.local.v1";
const STORAGE_EVENT = "relay-local-store";
const LOCAL_USER_ID = "local-user";
const LOCAL_PLAN: PlanTier = "free";

type LocalProjectEntry = {
  project: ProjectRecord;
  recipients: RecipientView[];
};

type LocalStore = {
  userEmail: string;
  projects: LocalProjectEntry[];
};

function emptyStore(): LocalStore {
  return {
    userEmail: "",
    projects: [],
  };
}

function canUseLocalStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function normalizeLocalStore(input: unknown): LocalStore {
  const parsed = input as Partial<LocalStore> | null;

  return {
    userEmail: parsed?.userEmail ?? "",
    projects: Array.isArray(parsed?.projects) ? parsed.projects : [],
  };
}

export function parseLocalStoreSnapshot(snapshot: string): LocalStore {
  if (!snapshot) {
    return emptyStore();
  }

  try {
    return normalizeLocalStore(JSON.parse(snapshot));
  } catch {
    return emptyStore();
  }
}

export function getLocalStoreSnapshot() {
  if (!canUseLocalStorage()) {
    return "";
  }

  return window.localStorage.getItem(STORAGE_KEY) ?? "";
}

export function readLocalStore(): LocalStore {
  return parseLocalStoreSnapshot(getLocalStoreSnapshot());
}

export function writeLocalStore(store: LocalStore) {
  if (!canUseLocalStorage()) {
    return;
  }

  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

export function subscribeLocalStore(callback: () => void) {
  if (!canUseLocalStorage()) {
    return () => {};
  }

  const listener = () => {
    callback();
  };

  window.addEventListener("storage", listener);
  window.addEventListener(STORAGE_EVENT, listener);

  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(STORAGE_EVENT, listener);
  };
}

export function createLocalProject(name: string) {
  const store = readLocalStore();
  const now = new Date().toISOString();
  const draft = buildProjectDraft(name);
  const project: ProjectRecord = {
    id: crypto.randomUUID(),
    user_id: LOCAL_USER_ID,
    name,
    subject: draft.subject,
    body: draft.body,
    columns: draft.columns,
    from_name: draft.fromName,
    reply_to: draft.replyTo,
    min_gap_seconds: draft.minGapSeconds,
    created_at: now,
    updated_at: now,
  };

  store.projects.unshift({
    project,
    recipients: [],
  });

  writeLocalStore(store);
  return project.id;
}

export function getLocalProjectSummaries(snapshot?: string) {
  const store = snapshot === undefined ? readLocalStore() : parseLocalStoreSnapshot(snapshot);

  return {
    plan: LOCAL_PLAN,
    userEmail: store.userEmail,
    projects: store.projects.map((entry) => buildProjectSummary(entry.project, entry.recipients)),
  };
}

export function getLocalWorkspace(projectId: string, snapshot?: string): ProjectWorkspaceData | null {
  const store = snapshot === undefined ? readLocalStore() : parseLocalStoreSnapshot(snapshot);
  const entry = store.projects.find((item) => item.project.id === projectId);

  if (!entry) {
    return null;
  }

  return {
    plan: LOCAL_PLAN,
    userId: LOCAL_USER_ID,
    userEmail: store.userEmail,
    project: entry.project,
    recipients: entry.recipients,
  };
}

export function saveLocalWorkspace(workspace: ProjectWorkspaceData) {
  const store = readLocalStore();
  const entryIndex = store.projects.findIndex((item) => item.project.id === workspace.project.id);

  const nextEntry: LocalProjectEntry = {
    project: {
      ...workspace.project,
      updated_at: new Date().toISOString(),
    },
    recipients: workspace.recipients,
  };

  if (entryIndex >= 0) {
    store.projects[entryIndex] = nextEntry;
  } else {
    store.projects.unshift(nextEntry);
  }

  store.userEmail = workspace.userEmail;
  writeLocalStore(store);
}
