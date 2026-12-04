import type { NextConfig } from "next";

function resolveJitsiOrigin(): string | null {
  const raw = (
    process.env.JITSI_DOMAIN ??
    process.env.NEXT_PUBLIC_JITSI_DOMAIN ??
    ""
  ).trim();
  if (!raw) return null;
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    // Static CSP subset only (cubic pr10 next.config:8): a full script-src
    // policy needs per-request nonces (proxy) to stay compatible with
    // Next.js inline scripts — that infra doesn't exist yet, so script
    // directives are deliberately absent. The static directives below are
    // safe without nonces and still narrow plugin/base/form abuse.
    const jitsiOrigin = resolveJitsiOrigin();
    const mediaAllowList = jitsiOrigin ? `self "${jitsiOrigin}"` : "self";
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            // geolocation=(self) for Presensi GPS; camera/microphone=(self) for Jitsi & Obrolan voice notes.
            value: `camera=(${mediaAllowList}), microphone=(${mediaAllowList}), geolocation=(self)`,
          },
          {
            key: "Content-Security-Policy",
            value:
              "base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self'",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
