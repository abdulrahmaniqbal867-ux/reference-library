// ============================================================
// Reference Library — client configuration
//
// This file is the ONLY place you put your Supabase credentials.
// It is loaded into the browser, so use the ANON (public) key,
// NEVER the service_role key. Row-Level Security in the database
// is what keeps each user's data private.
//
// Where to find these (Supabase dashboard -> Settings -> API):
//   url         -> Project URL
//   anonKey     -> Project API keys -> anon public
//
// AI keys live on the SERVER (edge functions / secrets), not here.
// See supabase/functions/ai-categorize/index.ts.
// ============================================================

window.APP_CONFIG = {
  // ---- Supabase (required for cloud mode) ----
  supabaseUrl:   "",          // e.g. "https://abcdefgh.supabase.co"
  supabaseAnonKey: "",       // the anon public key

  // When empty, the app runs in LOCAL mode:
  // it loads js/data-seed.js (your existing library) and uses the
  // browser for persistence. Use cloud mode for the real product.
  mode: "auto",              // "cloud" | "local" | "auto"
};
