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

  it("normalizes bare domain and strips trailing slashes", () => {
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "meet.jit.si/" })).toEqual({
      configured: true,
      domain: "meet.jit.si",
      baseUrl: "https://meet.jit.si",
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

  it("rejects insecure http in production and dangerous/invalid values", () => {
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
      {
        configured: false,
      },
    );
    expect(resolveJitsiConfig({ JITSI_DOMAIN: "bad domain" })).toEqual({
      configured: false,
    });
    expect(
      resolveJitsiConfig({ JITSI_DOMAIN: "https://user:pass@meet.jit.si" }),
    ).toEqual({ configured: false });
  });

  it("builds deterministic URL-safe room names and meeting URLs", () => {
    const orgId = "11111111-aaaa-4111-8111-111111111111";
    const convId = "22222222-bbbb-4222-8222-222222222222";
    const room = buildJitsiRoomName(orgId, convId);
    expect(room).toBe("openbizcrm-11111111-22222222");
    expect(buildJitsiRoomName(orgId, convId)).toBe(room);

    expect(
      buildJitsiMeetingUrl({ configured: false }, orgId, convId),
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
      ),
    ).toBe("https://meet.jit.si/openbizcrm-11111111-22222222");
  });

  it("resolveJitsiClientConfig returns serializable config for client components", () => {
    const orgId = "org-12345678";
    const convId = "conv-abcdef12";
    expect(resolveJitsiClientConfig(orgId, convId, {})).toEqual({
      configured: false,
      meetingUrl: null,
      roomName: "openbizcrm-org12345-convabcd",
    });
    expect(
      resolveJitsiClientConfig(orgId, convId, { JITSI_DOMAIN: "meet.jit.si" }),
    ).toEqual({
      configured: true,
      meetingUrl: "https://meet.jit.si/openbizcrm-org12345-convabcd",
      roomName: "openbizcrm-org12345-convabcd",
    });
  });
});
