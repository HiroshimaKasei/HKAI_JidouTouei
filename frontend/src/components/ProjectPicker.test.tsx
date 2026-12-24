import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listDriveProjects, listProjects } from "../api";
import { ProjectPicker } from "./ProjectPicker";

vi.mock("../api", () => ({ listProjects: vi.fn(), listDriveProjects: vi.fn() }));

describe("ProjectPicker", () => {
  beforeEach(() => {
    vi.mocked(listProjects).mockReset();
  });

  it("sorts and filters IDs without loading a hidden selection", async () => {
    const projects = ["zeta", "alpha", "Beta", "ALPHA-2"];
    vi.mocked(listProjects).mockResolvedValue(projects);
    const onLoad = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(<ProjectPicker language="en" onClose={onClose} onLoad={onLoad} />);
    const search = await screen.findByRole("searchbox", { name: "Search projects" });
    const group = screen.getByRole("radiogroup", { name: "Select a project" });
    expect(within(group).getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(["ALPHA-2", "Beta", "alpha", "zeta"]);
    expect(projects).toEqual(["zeta", "alpha", "Beta", "ALPHA-2"]);
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    search.focus();
    fireEvent.change(search, { target: { value: " ALpHa " } });
    expect(search).toHaveFocus();
    expect(within(group).getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(["ALPHA-2", "alpha"]);
    expect(screen.getByRole("button", { name: "Load" })).toBeDisabled();
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByRole("status")).toHaveTextContent("No matching projects");
    fireEvent.change(search, { target: { value: "beta" } });
    expect(screen.getByRole("radio", { name: "Beta" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("Beta"));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("opens a project file from Google Drive and explains why it cannot", async () => {
    vi.mocked(listProjects).mockResolvedValue(["local-project"]);
    const file = { path: "drive-file-1", name: "HK-1001_project_1", file_name: "HK-1001_project_1.hkai", folder: "2026", size: 1, modified: "2026-12-01T00:00:00Z" };
    vi.mocked(listDriveProjects).mockImplementation(async (query) => ({ files: query === "2040" ? [] : [file], truncated: false }));
    const onLoad = vi.fn();
    const onLoadDrive = vi.fn().mockRejectedValueOnce(new Error("google:offline")).mockResolvedValueOnce(true);
    const onClose = vi.fn();
    render(<ProjectPicker language="en" onClose={onClose} onLoad={onLoad} onLoadDrive={onLoadDrive} />);
    fireEvent.click(await screen.findByRole("radio", { name: "local-project" }));
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    // A choice in the other list must not stay loadable.
    expect(screen.getByRole("button", { name: "Load" })).toBeDisabled();
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001_project_1" }));
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Google cannot be reached");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onLoadDrive).toHaveBeenLastCalledWith("drive-file-1");
    expect(onLoad).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "2040" } });
    expect(await screen.findByText("No matching projects")).toBeInTheDocument();
    vi.mocked(listDriveProjects).mockRejectedValue(new Error("google:reconnect"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "x" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("The Google sign-in has expired");
  });

  it("shows no Drive choice when no results folder is set there", async () => {
    vi.mocked(listProjects).mockResolvedValue([]);
    render(<ProjectPicker language="en" onClose={vi.fn()} onLoad={vi.fn()} />);
    expect(await screen.findByText("No saved projects")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Google Drive" })).not.toBeInTheDocument();
  });

  it("keeps dialog focus trapping and restores focus on Escape", async () => {
    vi.mocked(listProjects).mockResolvedValue(["project"]);
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const { unmount } = render(<ProjectPicker language="ja" onClose={vi.fn()} onLoad={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveFocus();
    const search = await screen.findByRole("searchbox", { name: "プロジェクトを検索" });
    search.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveFocus();
    const close = vi.fn();
    unmount();
    expect(trigger).toHaveFocus();
    const second = render(<ProjectPicker language="ja" onClose={close} onLoad={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    second.unmount();
    trigger.remove();
  });
});
