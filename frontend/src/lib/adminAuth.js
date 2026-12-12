// Admin sign-in for the in-app admin console.
// Website: Google's own sign-in button (Google Identity Services).
// Android app: native Google sign-in (Credential Manager) via @capgo/capacitor-social-login,
// because Google blocks its sign-in pages inside an app's built-in browser view.
// Either way we get a Google ID token; the server checks it and the person's role.
import { Capacitor } from "@capacitor/core";
import { API } from "./api";

const TOKEN_KEY = "jagdamba_admin_token"; // sessionStorage: cleared when the app/browser closes
const HINT_KEY = "jagdamba_admin_hint";   // localStorage: only decides whether Profile shows the button

export const isNative = () => Capacitor.isNativePlatform();

// ---------- token ----------
const decode = (t) => {
  try { return JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch (e) { return {}; }
};
let memToken = null;

export const getAdminToken = () => {
  let t = memToken;
  if (!t) { try { t = sessionStorage.getItem(TOKEN_KEY); } catch (e) { /* storage blocked */ } }
  if (t && (decode(t).exp || 0) * 1000 > Date.now() + 30000) { memToken = t; return t; }
  return null;
};
const setAdminToken = (t) => {
  memToken = t;
  try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* noop */ }
};

// The hint is not a permission: it only stops the Admin button appearing for normal users.
// Every admin request is checked by the server.
export const adminHint = () => { try { return JSON.parse(localStorage.getItem(HINT_KEY) || "null"); } catch (e) { return null; } };
export const setAdminHint = (me) => {
  try { me ? localStorage.setItem(HINT_KEY, JSON.stringify({ email: me.email, role: me.role })) : localStorage.removeItem(HINT_KEY); } catch (e) { /* noop */ }
};

// ---------- API ----------
export class AdminError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function adminApi(path, { method = "GET", body, auth = true, timeoutMs = 75000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (auth) {
      const t = getAdminToken();
      if (!t) throw new AdminError(401, "Please sign in");
      headers.Authorization = `Bearer ${t}`;
    }
    const res = await fetch(`${API}${path}`, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal, cache: "no-store",
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty */ }
    if (!res.ok) {
      if (res.status === 401) setAdminToken(null);
      throw new AdminError(res.status, data?.detail || `Request failed (${res.status})`);
    }
    return data;
  } catch (e) {
    if (e instanceof AdminError) throw e;
    if (e.name === "AbortError") throw new AdminError(0, "The server took too long to answer. Try again.");
    throw new AdminError(0, "Can't reach the server. Check your internet connection.");
  } finally {
    clearTimeout(timer);
  }
}

export const getAdminConfig = () => adminApi("/admin/config", { auth: false });

// ---------- Google sign-in ----------
let gsiLoading = null;
const loadGsi = () => {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  if (!gsiLoading) {
    gsiLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = () => (window.google?.accounts?.id ? resolve(window.google.accounts.id) : reject(new Error("Google sign-in didn't load")));
      s.onerror = () => { gsiLoading = null; reject(new Error("Google sign-in didn't load. Check your connection or ad-blocker.")); };
      document.head.appendChild(s);
    });
  }
  return gsiLoading;
};

// Website: draws Google's button into `el`; calls onToken(idToken) after sign-in.
// `store: false` is used by the citizen "Continue with Google" (no admin token is kept).
export async function renderWebSignIn(el, clientId, onToken, { store = true, text = "signin_with", width } = {}) {
  const gsi = await loadGsi();
  gsi.initialize({
    client_id: clientId,
    callback: (resp) => { if (store) setAdminToken(resp.credential); onToken(resp.credential); },
    use_fedcm_for_prompt: true,
  });
  el.replaceChildren();
  gsi.renderButton(el, { theme: "filled_black", size: "large", text, shape: "pill", ...(width ? { width } : {}) });
}

// Android app: opens the phone's Google account picker.
let nativeReady = null;
export async function nativeSignIn(clientId, { store = true } = {}) {
  const { SocialLogin } = await import("@capgo/capacitor-social-login");
  if (!nativeReady) {
    nativeReady = SocialLogin.initialize({
      google: { webClientId: clientId, mode: "online", skipAuthOnlyAuthorizationAfterSignIn: true },
    }).catch((e) => { nativeReady = null; throw e; });
  }
  await nativeReady;
  const res = await SocialLogin.login({ provider: "google", options: {} });
  const idToken = res?.result?.idToken;
  if (!idToken) throw new Error("Google didn't return a sign-in. Please try again.");
  if (store) setAdminToken(idToken);
  return idToken;
}

export async function adminSignOut() {
  setAdminToken(null);
  setAdminHint(null);
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch (e) { /* noop */ }
  if (isNative()) {
    try {
      const { SocialLogin } = await import("@capgo/capacitor-social-login");
      await SocialLogin.logout({ provider: "google" });
    } catch (e) { /* already signed out */ }
  }
}
