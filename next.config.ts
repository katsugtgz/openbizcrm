import type { NextConfig } from "next";

const JITSI_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function resolveJitsiOrigin(): string | null {
  // M18: Treat blank JITSI_DOMAIN="" as unset so NEXT_PUBLIC_JITSI_DOMAIN is not masked.
  const raw = (
    process.env.JITSI_DOMAIN?.trim() ||
    process.env.NEXT_PUBLIC_JITSI_DOMAIN?.trim() ||
    ""
  ).trim();
  if (!raw || /\s/.test(raw) || raw.startsWith("//")) return null;
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(raw) &&
    !/^https?:\/\//i.test(raw) &&
    !/^[a-z0-9.-]+:\d+(?:\/|$)/i.test(raw)
  ) {
    return null;
  }
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    // M18: Never allow plaintext http: origin in production Permissions-Policy.
    if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    const h = parsed.hostname;
    if (
      !h ||
      (h.toLowerCase() !== "localhost" &&
        (h.startsWith(".") ||
          h.endsWith(".") ||
          h.split(".").length < 2 ||
          !h.split(".").every((l) => JITSI_LABEL_RE.test(l))))
    ) {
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
