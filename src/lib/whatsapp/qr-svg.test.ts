import { describe, expect, it } from "vitest";
import { renderQrSvg } from "./qr-svg";

describe("renderQrSvg", () => {
  it("generates valid ISO/IEC 18004 SVG markup in-process", async () => {
    const svg = await renderQrSvg("2@baileys-demo-qr-payload,abc123,def456");
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain("viewBox=");
    expect(svg).toContain("<path");
    expect(svg).toContain("</svg>");
    expect(svg).not.toContain("<image");
    expect(svg).not.toContain("<script");
  });

  it("rejects empty payload", async () => {
    await expect(renderQrSvg("   ")).rejects.toThrow("kosong");
  });
});
