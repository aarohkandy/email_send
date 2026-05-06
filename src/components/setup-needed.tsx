type SetupNeededProps = {
  title: string;
};

export function SetupNeeded({ title }: SetupNeededProps) {
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: "24px",
      }}
    >
      <section
        style={{
          width: "100%",
          maxWidth: "440px",
          padding: "28px",
          borderRadius: "28px",
          background: "rgba(255,255,255,0.78)",
          border: "1px solid rgba(16,32,56,0.08)",
          boxShadow: "0 32px 90px rgba(30,61,110,0.12)",
        }}
      >
        <p
          style={{
            marginBottom: "8px",
            color: "rgba(16,32,56,0.55)",
            fontSize: "0.72rem",
            fontWeight: 600,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
          }}
        >
          Supabase
        </p>
        <h1
          style={{
            marginBottom: "10px",
            fontFamily: "var(--font-display), sans-serif",
            fontSize: "2rem",
            lineHeight: 1,
          }}
        >
          {title}
        </h1>
        <p style={{ color: "rgba(16,32,56,0.72)", lineHeight: 1.6 }}>
          Add the env keys, then finish Google auth in <code>docs/supabase.md</code>.
        </p>
      </section>
    </main>
  );
}
