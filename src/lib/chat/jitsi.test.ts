import { describe, expect, it } from "vitest";
import {
  buildJitsiMeetingUrl,
  buildJitsiRoomName,
  resolveJitsiClientConfig,
  resolveJitsiConfig,
} from "./jitsi";

describe("jitsi config (pure)", () => {
  it("returns configured: false when JITSI_DOMAIN and NEXT_PUBLIC_JITSI_DOMAIN are unset or blank", () => {
    expect(resolveJitsiConfig({})).toEqual({ configured: false });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "   " })).toEqual({
      configured: false,
    });
    expect(
      resolveJitsiConfig({ JITSI_DOMAIN: "", NEXT_PUBLIC_JITSI_DOMAIN: "" }),
    ).toEqual({ configured: false });
  });

  it("M18: falls back to NEXT_PUBLIC_JITSI_DOMAIN when JITSI_DOMAIN is blank", () => {
    expect(
      resolveJitsiConfig({
        JITSI_DOMAIN: "",
        NEXT_PUBLIC_JITSI_DOMAIN: "meet.contoh.id",
      }),
    ).toEqual({
      configured: true,
      domain: "meet.contoh.id",
      baseUrl: "https://meet.contoh.id",
    });
  });

  it("normalizes bare domain, host:port (L7), and strips trailing slashes", () => {
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "meet.jit.si/" })).toEqual({
      configured: true,
      domain: "meet.jit.si",
      baseUrl: "https://meet.jit.si",
    });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "jitsi.local:8443" })).toEqual({
      configured: true,
      domain: "jitsi.local:8443",
      baseUrl: "https://jitsi.local:8443",
    });
    expect(
      resolveJitsiConfig({
        NEXT_PUBLIC_JITSI_DOMAIN: "https://jitsi.contoh.id///",
      }),
    ).toEqual({
      configured: true,
      domain: "jitsi.contoh.id",
      baseUrl: "https://jitsi.contoh.id",
    });
  });

  it("rejects insecure http in production and dangerous/invalid values (L7)", () => {
    expect(
      resolveJitsiConfig({
        JITSI_DOMAIN: "http://jitsi.contoh.id",
        NODE_ENV: "production",
      }),
    ).toEqual({ configured: false });
    expect(
      resolveJitsiConfig({
        JITSI_DOMAIN: "http://localhost:8443",
        NODE_ENV: "development",
      }),
    ).toEqual({
      configured: true,
      domain: "localhost:8443",
      baseUrl: "http://localhost:8443",
    });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "javascript:alert(1)" })).toEqual(
      { configured: false },
    );
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "//evil.com" })).toEqual({
      configured: false,
    });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "https://." })).toEqual({
      configured: false,
    });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "https://.evil.com" })).toEqual({
      configured: false,
    });
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "bad domain" })).toEqual({
      configured: false,
    });
    expect(
      resolveJitsiConfig({ JITSI_DOMAIN: "https://user:pass@meet.jit.si" }),
    ).toEqual({ configured: false });
  });

  it("M15: builds high-entropy unguessable room names that rotate with meetingToken", () => {
    const orgId = "11111111-aaaa-4111-8111-111111111111";
    const convId = "22222222-bbbb-4222-8222-222222222222";
    const room1 = buildJitsiRoomName(orgId, convId, "token-v1");
    const room2 = buildJitsiRoomName(orgId, convId, "token-v2");

    expect(room1).toMatch(/^openbizcrm-[0-9a-f]{32}$/);
    expect(room1).not.toContain("11111111");
    expect(room1).not.toContain("22222222");
    expect(buildJitsiRoomName(orgId, convId, "token-v1")).toBe(room1);
    expect(room2).not.toBe(room1);

    expect(
      buildJitsiMeetingUrl({ configured: false }, orgId, convId, "token-v1"),
    ).toBeNull();
    expect(
      buildJitsiMeetingUrl(
        {
          configured: true,
          domain: "meet.jit.si",
          baseUrl: "https://meet.jit.si",
        },
        orgId,
        convId,
        "token-v1",
      ),
    ).toBe(`https://meet.jit.si/${room1}`);
  });

  it("resolveJitsiClientConfig returns serializable config for client components", () => {
    const orgId = "org-12345678";
    const convId = "conv-abcdef12";
    const expectedRoom = buildJitsiRoomName(orgId, convId, "tok-1", {});
    expect(resolveJitsiClientConfig(orgId, convId, {}, "tok-1")).toEqual({
      configured: false,
      meetingUrl: null,
      roomName: expectedRoom,
    });
    expect(
      resolveJitsiClientConfig(
        orgId,
        convId,
        { JITSI_DOMAIN: "meet.jit.si" },
        "tok-1",
      ),
    ).toEqual({
      configured: true,
      meetingUrl: `https://meet.jit.si/${expectedRoom}`,
      roomName: expectedRoom,
    });
  });
});
