import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LandingProductPreview } from "@/components/landing/landing-product-preview";

describe("landing product preview", () => {
  it("hides the mockup from assistive tech instead of reading out fabricated figures", () => {
    const { container } = render(<LandingProductPreview />);

    const preview = container.firstElementChild as HTMLElement;
    expect(preview).toHaveAttribute("aria-hidden", "true");
    expect(preview).not.toHaveAttribute("role");
    expect(preview).not.toHaveAttribute("aria-label");
  });
});
