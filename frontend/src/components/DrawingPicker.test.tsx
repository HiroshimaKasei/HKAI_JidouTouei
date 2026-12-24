import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, listDrawings } from "../api";
import { DrawingPicker } from "./DrawingPicker";

vi.mock("../api", () => ({
  listDrawings: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

function drawing(name: string, folder = "") {
  return { path: `${folder ? `${folder}/` : ""}${name}.pdf`, name, file_name: `${name}.pdf`, folder, size: 1, modified: "2026-12-01T00:00:00+00:00" };
}

describe("DrawingPicker", () => {
  beforeEach(() => {
    vi.mocked(listDrawings).mockReset();
  });

  it("searches on the server by part number and opens only the visible selection", async () => {
    vi.mocked(listDrawings).mockImplementation(async (query) => ({
      drawings: query === "2040" ? [drawing("HK-2040", "2026")] : [drawing("HK-1001"), drawing("HK-2040", "2026")],
      truncated: false,
    }));
    const onOpen = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(<DrawingPicker language="en" onClose={onClose} onOpen={onOpen} />);

    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search by part number or file name" }), { target: { value: " 2040 " } });
    await waitFor(() => expect(listDrawings).toHaveBeenLastCalledWith("2040"));
    await waitFor(() => expect(screen.queryByRole("radio", { name: "HK-1001" })).not.toBeInTheDocument());
    // The earlier selection is no longer listed, so it must not be openable.
    expect(screen.getByRole("button", { name: "Open" })).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "HK-2040" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: "2026/HK-2040.pdf" })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("stays open when the drawing was not opened and explains an unavailable folder in Japanese", async () => {
    vi.mocked(listDrawings).mockResolvedValue({ drawings: [drawing("HK-1001")], truncated: true });
    const onOpen = vi.fn().mockResolvedValue(false);
    const onClose = vi.fn();
    const view = render(<DrawingPicker language="ja" onClose={onClose} onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    expect(screen.getByText("件数が多いため一部のみ表示しています。検索で絞り込んでください。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "開く" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    await act(async () => {});
    expect(onClose).not.toHaveBeenCalled();
    view.unmount();

    vi.mocked(listDrawings).mockRejectedValue(new ApiError(503, "The drawing folder is not available"));
    render(<DrawingPicker language="ja" onClose={onClose} onOpen={onOpen} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("図面フォルダを開けません");
    expect(screen.getByRole("button", { name: "開く" })).toBeDisabled();
  });

  it("explains problems with Google Drive in the operator's language", async () => {
    vi.mocked(listDrawings).mockRejectedValue(new ApiError(503, "google:reconnect"));
    const view = render(<DrawingPicker language="ja" onClose={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Google のサインインが切れました");
    view.unmount();
    vi.mocked(listDrawings).mockResolvedValue({ drawings: [drawing("HK-1001")], truncated: false });
    render(<DrawingPicker language="en" onClose={vi.fn()} onOpen={vi.fn().mockRejectedValue(new ApiError(404, "google:not_found"))} />);
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Load failed: Not found in Drive.");
  });

  it("distinguishes an empty folder from a search with no match and closes with Escape", async () => {
    vi.mocked(listDrawings).mockResolvedValue({ drawings: [], truncated: false });
    const onClose = vi.fn();
    render(<DrawingPicker language="en" onClose={onClose} onOpen={vi.fn()} />);
    expect(await screen.findByText("No PDFs in the drawing folder")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(await screen.findByText("No matching drawings")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
