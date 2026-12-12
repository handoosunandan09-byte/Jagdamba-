import { Capacitor, registerPlugin } from "@capacitor/core";
import { API, getDeviceId } from "./api";

// "Protection when the app is closed" (Android only). Native code:
// android/app/src/main/java/com/jagdamba/safety/GuardPlugin.java + GuardService.java
const Guard = registerPlugin("JagdambaGuard");

export const guardAvailable = () => Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("JagdambaGuard");

const ORB_WANTED = "jagdamba_orb_wanted";

export async function guardStatus() {
  if (!guardAvailable()) return { available: false };
  try { return await Guard.status(); } catch (e) { return { available: false, error: e.message }; }
}

// Saves the server address + this phone's id natively, so SOS works with the app closed
export async function guardConfigure() {
  if (!guardAvailable()) return;
  try { await Guard.configure({ api: API, deviceId: getDeviceId() }); } catch (e) { /* noop */ }
}

export async function guardStart() {
  await guardConfigure();
  await Guard.start();
}
export const guardStop = () => Guard.stop();
export const guardSafe = () => Guard.safe();
export const guardSetOrb = (enabled) => Guard.setOrb({ enabled });
export const guardOverlaySettings = () => Guard.openOverlaySettings();
export const guardAppSettings = () => Guard.openAppSettings();
export const guardPinWidget = async () => { try { return (await Guard.pinWidget()).requested; } catch (e) { return false; } };

// The orb needs "Display over other apps", granted in Android settings; remember the wish meanwhile
export const orbWanted = () => { try { return localStorage.getItem(ORB_WANTED) === "1"; } catch (e) { return false; } };
export const setOrbWanted = (on) => { try { localStorage.setItem(ORB_WANTED, on ? "1" : "0"); } catch (e) { /* noop */ } };

export const onGuardLaunch = (fn) => {
  if (!guardAvailable()) return () => {};
  const h = Guard.addListener("launch", (d) => fn(d?.action));
  return () => { Promise.resolve(h).then((x) => x?.remove?.()); };
};
