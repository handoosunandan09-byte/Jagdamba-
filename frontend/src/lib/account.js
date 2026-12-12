import { API, getDeviceId } from "./api";
import { isNative, nativeSignIn, renderWebSignIn } from "./adminAuth";

// Optional citizen account ("Continue with Google"). Never required for SOS or any safety feature.
// Signing in links this phone to the Google account so name + trusted contacts return on a new phone.

const ACCOUNT_KEY = "jagdamba_account";
const WELCOME_KEY = "jagdamba_welcomed";

const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* noop */ } };

export const getAccount = () => { try { return JSON.parse(read(ACCOUNT_KEY) || "null"); } catch (e) { return null; } };
export const welcomed = () => read(WELCOME_KEY) === "1";
export const markWelcomed = () => write(WELCOME_KEY, "1");

async function call(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Device-Id": getDeviceId() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
  return data;
}

let cfg = null;
export const authConfig = () => (cfg ||= call("/auth/config").catch((e) => { cfg = null; throw e; }));

async function finish(credential) {
  const res = await call("/auth/google", { credential });
  write(ACCOUNT_KEY, JSON.stringify(res.account));
  markWelcomed();
  return res;
}

// Android app: the phone's Google account picker
export async function signInNative() {
  const { google_client_id: id } = await authConfig();
  return finish(await nativeSignIn(id, { store: false }));
}

// Website: Google draws its own button into `el`
export async function mountGoogleButton(el, onDone, onError) {
  const { google_client_id: id, enabled } = await authConfig();
  if (!enabled) throw new Error("Google sign-in isn't switched on yet");
  await renderWebSignIn(el, id, (cred) => finish(cred).then(onDone, onError), { store: false, text: "continue_with", width: 280 });
}

export async function signOutAccount() {
  try { await call("/auth/signout", {}); } catch (e) { /* offline: still forget locally */ }
  write(ACCOUNT_KEY, null);
}

export { isNative };
