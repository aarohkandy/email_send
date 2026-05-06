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
      <section className={styles.layout}>
        <div className={styles.hero}>
          <p className={styles.eyebrow}>Relay</p>
          <h1 className={styles.headline}>Projects, template, list, send.</h1>
        </div>

        <div className={styles.auth}>
          <button
            className={styles.button}
            disabled={pending}
            type="button"
            onClick={handleGoogleSignIn}
          >
            {pending ? "Opening..." : "Continue with Google"}
          </button>
        </div>
      </section>
    </main>
  );
}
