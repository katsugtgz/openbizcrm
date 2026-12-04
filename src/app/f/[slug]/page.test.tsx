import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkPublicThrottle: vi.fn(),
  verifyAssignmentToken: vi.fn(),
  getFormBySlug: vi.fn(),
}));

vi.mock("@/app/r/[slug]/guard", () => ({
  checkPublicThrottle: mocks.checkPublicThrottle,
  verifyAssignmentToken: mocks.verifyAssignmentToken,
}));

vi.mock("@/lib/review/service", () => ({
  getFormBySlug: mocks.getFormBySlug,
}));

vi.mock("@/app/r/[slug]/public-submit", () => ({
  PublicSubmit: ({ slug, token }: { slug: string; token: string }) => (
    <div data-testid="public-submit" data-slug={slug} data-token={token} />
  ),
}));

import PublicFormPage from "./page";

const VALID_UUID = "11111111-1111-4111-8111-111111111111";

describe("PublicFormPage (/f/[slug]) M38 non-UUID guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkPublicThrottle.mockResolvedValue(true);
    mocks.verifyAssignmentToken.mockResolvedValue(true);
    mocks.getFormBySlug.mockResolvedValue({
      id: "22222222-2222-4222-8222-222222222222",
      orgId: "33333333-3333-4333-8333-333333333333",
      title: "Survei Kepuasan",
      description: "Isi dengan jujur",
      status: "active",
      fields: [],
    });
  });

  it("rejects missing ?a= token before hitting throttle or DB", async () => {
    const ui = await PublicFormPage({
      params: Promise.resolve({ slug: "survei-1" }),
      searchParams: Promise.resolve({}),
    });
    render(ui);

    expect(
      screen.getByText(/tautan tidak lengkap atau tidak valid/i),
    ).toBeInTheDocument();
    expect(mocks.checkPublicThrottle).not.toHaveBeenCalled();
    expect(mocks.getFormBySlug).not.toHaveBeenCalled();
    expect(mocks.verifyAssignmentToken).not.toHaveBeenCalled();
  });

  it.each([
    "not-a-uuid",
    "12345",
    "11111111-1111-4111-8111-11111111111g",
    "' OR 1=1 --",
  ])(
    "rejects non-UUID ?a=%s before hitting throttle or DB (M38 parity)",
    async (badToken) => {
      const ui = await PublicFormPage({
        params: Promise.resolve({ slug: "survei-1" }),
        searchParams: Promise.resolve({ a: badToken }),
      });
      render(ui);

      expect(
        screen.getByText(/tautan tidak lengkap atau tidak valid/i),
      ).toBeInTheDocument();
      expect(mocks.checkPublicThrottle).not.toHaveBeenCalled();
      expect(mocks.getFormBySlug).not.toHaveBeenCalled();
      expect(mocks.verifyAssignmentToken).not.toHaveBeenCalled();
    },
  );

  it.each([[[VALID_UUID]], [[VALID_UUID, VALID_UUID]]])(
    "rejects array ?a= query params (%j) before hitting throttle or DB",
    async (badArray) => {
      const ui = await PublicFormPage({
        params: Promise.resolve({ slug: "survei-1" }),
        searchParams: Promise.resolve({ a: badArray }),
      });
      render(ui);

      expect(
        screen.getByText(/tautan tidak lengkap atau tidak valid/i),
      ).toBeInTheDocument();
      expect(mocks.checkPublicThrottle).not.toHaveBeenCalled();
      expect(mocks.getFormBySlug).not.toHaveBeenCalled();
      expect(mocks.verifyAssignmentToken).not.toHaveBeenCalled();
    },
  );

  it("throttles valid UUID requests without touching DB when over limit", async () => {
    mocks.checkPublicThrottle.mockResolvedValueOnce(false);

    const ui = await PublicFormPage({
      params: Promise.resolve({ slug: "survei-1" }),
      searchParams: Promise.resolve({ a: VALID_UUID }),
    });
    render(ui);

    expect(screen.getByText(/terlalu banyak permintaan/i)).toBeInTheDocument();
    expect(mocks.checkPublicThrottle).toHaveBeenCalledWith(
      "public-form:survei-1",
      60,
      "public-form-global:survei-1",
      600,
    );
    expect(mocks.getFormBySlug).not.toHaveBeenCalled();
    expect(mocks.verifyAssignmentToken).not.toHaveBeenCalled();
  });

  it("renders form when valid UUID token passes throttle, form lookup, and token verification", async () => {
    const ui = await PublicFormPage({
      params: Promise.resolve({ slug: "survei-1" }),
      searchParams: Promise.resolve({ a: VALID_UUID }),
    });
    render(ui);

    expect(screen.getByText("Survei Kepuasan")).toBeInTheDocument();
    expect(screen.getByTestId("public-submit")).toHaveAttribute(
      "data-token",
      VALID_UUID,
    );
    expect(mocks.checkPublicThrottle).toHaveBeenCalledTimes(1);
    expect(mocks.getFormBySlug).toHaveBeenCalledWith("survei-1");
    expect(mocks.verifyAssignmentToken).toHaveBeenCalledWith(
      VALID_UUID,
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    );
  });
});
