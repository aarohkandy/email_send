"use client";

import { useState } from "react";

import { createClient } from "@/lib/supabase/client";

import styles from "./sign-in-screen.module.css";

export function SignInScreen() {
  const [pending, setPending] = useState(false);

  async function handleGoogleSignIn() {
    setPending(true);

    const supabase = createClient();
    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=/projects`,
      },
    });
  }

  return (
    <main className={styles.shell}>
      <section className={styles.panel}>
        <div className={styles.hero}>
          <div className={styles.badge}>Relay</div>
          <p className={styles.kicker}>quiet software for loud outreach weeks.</p>
          <h1 className={styles.headline}>build the list. shape the note. send without making it weird.</h1>
          <p className={styles.copy}>
            Relay is for small outbound runs that still deserve taste. One workspace for the copy,
            the rows, the pacing, and the moments where things break a little.
          </p>
          <div className={styles.signalRow}>
            <span className={styles.signal}>Google auth</span>
            <span className={styles.signal}>Gmail send</span>
            <span className={styles.signal}>Project limits</span>
          </div>
          <div className={styles.statGrid}>
            <div className={styles.statCard}>
              <span>Templates</span>
              <strong>personal, not precious</strong>
            </div>
            <div className={styles.statCard}>
              <span>Rows</span>
              <strong>spreadsheet first</strong>
            </div>
            <div className={styles.statCard}>
              <span>Sends</span>
              <strong>paced on purpose</strong>
            </div>
          </div>
        </div>

        <div className={styles.auth}>
          <p className={styles.eyebrow}>Sign in</p>
          <h2 className={styles.title}>use google and get in.</h2>
          <p className={styles.authCopy}>
            Google gets you into the app. Gmail app passwords handle sending once you are inside a
            project. Different jobs, cleaner boundary.
          </p>
          <button
            className={styles.button}
            disabled={pending}
            type="button"
            onClick={handleGoogleSignIn}
          >
            {pending ? "Opening..." : "Continue with Google"}
          </button>
          <p className={styles.note}>The auth flow opens with Google, then drops you back into Relay.</p>
        </div>
      </section>
    </main>
  );
}
