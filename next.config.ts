import type { NextConfig } from "next";
import path from "node:path";

import { copyPdfjsAssets } from "@minty/shared/next";

import { FLASK_BASE } from "./lib/flaskBase";

// pdf.js's worker, cMaps and fonts into /public/pdfjs (gitignored), served same-origin for the
// chat's preview of an attached PDF (@minty/shared/pdfPreview, user 2026-12-08). Here because
// Node evaluates this file at the start of dev and build.
copyPdfjsAssets();

/**
 * Sent with every response (the URL security round, 2026-10-05). Same values in minty-web,
 * minty-payment-request-web and minty-onboarding-web, and in Flask (pettycash/core/http_hardening.py).
 * - Referrer-Policy same-origin: another site never sees a path or query from here (tokens).
 * - frame-ancestors / X-Frame-Options: only this app may frame its pages (clickjacking).
 * - HSTS in production builds only; a browser ignores it over plain http anyway.
 */
const securityHeaders = [
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
    : []),
];

/**
 * Sign-in is minty-web's since phase 2 (2026-10-05): log in, sign up and invitations were this
 * app's /auth and /auth/confirm. Nothing links there any more; an old bookmark goes through Flask,
 * which knows where sign-in lives - `/register` forwards to sign-up, `/` to log in. Flask's address
 * is the one this app already has (lib/flaskBase.ts), so no variable of minty-web's is needed here.
 */

const nextConfig: NextConfig = {
  // @minty/shared ships .ts source (since this app imports @minty/shared/amountInput, not just
  // its theme.css), so Next has to compile it; development gets the same from withMintyDefaults.
  transpilePackages: ["@minty/shared"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [
      {
        source: "/auth",
        has: [{ type: "query", key: "mode", value: "signup" }],
        destination: `${FLASK_BASE}/register`,
        permanent: false,
      },
      { source: "/auth", destination: `${FLASK_BASE}/`, permanent: false },
      { source: "/auth/confirm", destination: `${FLASK_BASE}/`, permanent: false },
    ];
  },
  turbopack: {
    // Pin the workspace root to this folder so Next.js doesn't infer the
    // parent repo as the root (multiple lockfiles exist in the monorepo).
    root: path.join(__dirname),
  },
  // The two sibling URLs this app reads, inlined at build time into the client bundle
  // and the server. Raw values only ('' when unset - Next skips an undefined key and
  // leaves `process.env.X` un-inlined); the defaults and the trailing-slash strip live
  // where they are read: ACCOUNTS_API_URL in lib/flaskBase.ts, ONBOARDING_API_URL in
  // lib/apiRoutes.ts.
  env: {
    ACCOUNTS_API_URL: process.env.ACCOUNTS_API_URL ?? "",
    ONBOARDING_API_URL: process.env.ONBOARDING_API_URL ?? "",
    // The build's commit, on every ui_event row (components/ui/UsageTrackerHost.tsx; "dev" locally).
    APP_VERSION: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 12),
  },
  /** `next upgrade --agent` reads this: security releases only (2026-11-23, 16.4.2 → 16.4.6). */
  experimental: { agentUpgrade: "security" },
};

export default nextConfig;
