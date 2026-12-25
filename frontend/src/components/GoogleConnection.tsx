import { useEffect, useRef, useState } from "react";

import { cancelGoogleSignIn, disconnectGoogle, getGoogleStatus, setGoogleClient, startGoogleSignIn, type GoogleStatus } from "../api";
import { inProgramWindow, openInBrowser } from "../desktop";
import { errorText, googleMessage } from "../googleText";
import { translate, type Language, type TranslationKey } from "../i18n";

type Props = {
  language: Language;
  status: GoogleStatus | null;
  onStatus: (status: GoogleStatus) => void;
};

const POLL_MS = 2000;
const STATE_KEYS: Record<GoogleStatus["state"], TranslationKey> = {
  no_client: "googleNoClient",
  signed_out: "googleSignedOut",
  connected: "googleConnected",
  reconnect: "googleReconnect",
};
const SETUP_STEPS: TranslationKey[] = ["googleSetup1", "googleSetup2", "googleSetup3", "googleSetup4", "googleSetup5"];

// Signing in happens on Google's own page in another tab. This page only starts
// it and watches the server until the answer has arrived there.
export function GoogleConnection({ language, status, onStatus }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [signInUrl, setSignInUrl] = useState("");
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const t = (key: TranslationKey) => translate(language, key);
  const signingIn = Boolean(status?.signing_in);

  useEffect(() => {
    if (!signingIn) {
      setSignInUrl("");
      return;
    }
    const handle = window.setInterval(() => {
      // A missed answer is not an error: the next one follows.
      void getGoogleStatus().then((next) => onStatusRef.current(next)).catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(handle);
  }, [signingIn]);

  async function run(action: () => Promise<GoogleStatus>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      onStatus(await action());
    } catch (err) {
      setError(errorText(language, err));
    } finally {
      setBusy(false);
    }
  }

  function signIn() {
    // The program window uses the PC's own browser: Google refuses to sign in inside it. In a browser the tab is
    // opened by the click itself, because tabs opened later are blocked.
    const tab = inProgramWindow() ? null : window.open("about:blank", "_blank");
    void run(async () => {
      try {
        const { auth_url } = await startGoogleSignIn();
        setSignInUrl(auth_url);
        openInBrowser(auth_url);
        if (tab) {
          tab.opener = null;
          tab.location.replace(auth_url);
        }
      } catch (err) {
        tab?.close();
        throw err;
      }
      return getGoogleStatus();
    });
  }

  function clientFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void run(() => setGoogleClient(file));
  }

  const state = status?.state;
  const chip = state === "connected" ? "status-chip ok" : state === "reconnect" ? "status-chip bad" : "status-chip";
  return (
    <section className="settings-section" aria-labelledby="settings-google">
      <h3 id="settings-google">{t("googleSection")}</h3>
      <p className="hint">{t("googleIntro")}</p>
      <div className="settings-field settings-inline">
        {state ? <span className={chip}>{t(STATE_KEYS[state])}</span> : <span role="status">{t("loading")}</span>}
        {status?.email ? <span>{t("googleAccount")}: <strong>{status.email}</strong></span> : null}
      </div>
      {state === "no_client" ? (
        <details className="google-setup" open>
          <summary>{t("googleSetup")}</summary>
          <ol>{SETUP_STEPS.map((step) => <li key={step}>{t(step)}</li>)}</ol>
          <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">console.cloud.google.com</a>
        </details>
      ) : null}
      {signingIn ? (
        <div className="settings-notice" role="status">
          <p>{t("googleWaiting")}</p>
          {signInUrl ? <p><a href={signInUrl} target="_blank" rel="noreferrer">{t("googleOpenPage")}</a></p> : null}
          <button type="button" onClick={() => void run(cancelGoogleSignIn)} disabled={busy}>{t("cancel")}</button>
        </div>
      ) : null}
      {state ? (
        <>
          <div className="settings-field settings-inline">
            {!signingIn && (state === "signed_out" || state === "reconnect")
              ? <button type="button" className="primary-action" onClick={signIn} disabled={busy}>{t("googleSignIn")}</button> : null}
            {state === "connected" || state === "reconnect"
              ? <button type="button" onClick={() => { if (window.confirm(t("googleSignOutConfirm"))) void run(disconnectGoogle); }} disabled={busy}>{t("googleSignOut")}</button> : null}
            {!signingIn && state !== "connected" ? (
              <label className={state === "no_client" ? "action-btn primary-action" : "action-btn"}>
                {t(state === "no_client" ? "googleLoadClient" : "googleChangeClient")}
                <input type="file" accept=".json,application/json" onChange={clientFile} disabled={busy} />
              </label>
            ) : null}
          </div>
          {error || (status?.error && !signingIn) ? <p className="error-text" role="alert">{error || googleMessage(language, status?.error ?? "")}</p> : null}
          {state !== "no_client" ? <p className="hint">{t("googleImmediate")}</p> : null}
          {state !== "connected" ? <p className="hint">{t("googleAccess")}</p> : null}
          <p className="hint">{t("googleMainPc")}</p>
        </>
      ) : null}
    </section>
  );
}
