// The program window (backend/app/desktop/window.py). An ordinary browser has none of this.
type WindowApi = {
  open_external: (url: string) => Promise<boolean>;
  ask_before_closing: (question: string) => Promise<void>;
};

declare global {
  interface Window {
    pywebview?: { api?: Partial<WindowApi> };
  }
}

// Opens a page in the PC's own browser; false when this page is already in one.
export function openInBrowser(url: string): boolean {
  const open = window.pywebview?.api?.open_external;
  if (!open) return false;
  void open(url);
  return true;
}

export function inProgramWindow(): boolean {
  return Boolean(window.pywebview?.api?.open_external);
}

// The question the window asks before it closes; empty while nothing would be lost.
export function askBeforeClosing(question: string): void {
  void window.pywebview?.api?.ask_before_closing?.(question);
}
