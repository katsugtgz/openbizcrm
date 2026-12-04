import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/app/(app)/crm/actions", () => ({
  closeDealAction: vi.fn(),
  deleteDealAction: vi.fn(),
  setQuotationAction: vi.fn(),
  createActivityAction: vi.fn(),
  updateDealAction: vi.fn(),
}));

import { DealActions } from "./deal-actions";

describe("DealActions", () => {
  it("shows quotation and close actions when deal is open", () => {
    render(<DealActions dealId="d1" quotationStatus="draft" status="open" />);
    expect(
      screen.getByRole("button", { name: "Kirim Quotation" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close Won" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close Lost" }),
    ).toBeInTheDocument();
  });

  it.each(["won", "lost"] as const)(
    "hides all quotation and close buttons when deal is %s",
    (closedStatus) => {
      const { rerender } = render(
        <DealActions
          dealId="d1"
          quotationStatus="draft"
          status={closedStatus}
        />,
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();

      rerender(
        <DealActions
          dealId="d1"
          quotationStatus="sent"
          status={closedStatus}
        />,
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    },
  );
});
