import React, { useEffect, useRef } from "react";

// The animated Jagdamba logo.
// A CSS 3D "medallion": the artwork plus a stack of darker copies behind it gives it real
// thickness, so the 360-degree turn looks solid from the side. No 3D library needed, so it
// runs smoothly on low-end Android phones too, and needs no WebGL.
//   mode "intro": rises out of darkness, golden glow, lotus glow, light sweep, then turns (3 s)
//   mode "idle":  slow continuous turn (one turn every 10 s)
// "Reduce motion" users get the still logo. Purely decorative: it never blocks a tap.

const IMG = `${process.env.PUBLIC_URL || ""}/brand/jagdamba-logo-512.png`;
const INTRO_MS = 3000;
const LAYERS = 9; // thickness slices
const prefersReducedMotion = () => { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } };

const BrandEmblem = ({ size = 260, mode = "intro", onIntroEnd, className = "" }) => {
  const endRef = useRef(onIntroEnd);
  endRef.current = onIntroEnd;
  const still = prefersReducedMotion();

  useEffect(() => {
    if (mode !== "intro") return undefined;
    const t = setTimeout(() => endRef.current?.(), still ? 500 : INTRO_MS);
    return () => clearTimeout(t);
  }, [mode, still]);

  if (still) {
    return (
      <div className={`relative ${className}`} style={{ width: size, height: size }} aria-hidden="true">
        <img src={IMG} alt="" className="absolute inset-0 w-full h-full" draggable="false" />
      </div>
    );
  }

  const depth = 0.045; // thickness as a share of the size
  return (
    <div className={`relative jg-wrap ${mode === "intro" ? "jg-intro" : ""} ${className}`} style={{ width: size, height: size, "--jg-depth": depth }} aria-hidden="true">
      <span className="jg-glow absolute inset-[-12%] rounded-full" />
      <div className="jg-stage absolute inset-0">
        <div className={`jg-spin absolute inset-0 ${mode === "intro" ? "jg-spin-delayed" : ""}`}>
          {Array.from({ length: LAYERS }, (_, i) => (
            <img key={i} src={IMG} alt="" draggable="false" className="jg-slice absolute inset-0 w-full h-full"
              style={{ transform: `translateZ(calc(var(--jg-size) * ${-depth * ((i + 1) / LAYERS)}))` }} />
          ))}
          <div className="jg-face absolute inset-0">
            <img src={IMG} alt="" className="w-full h-full" draggable="false" />
            <span className="jg-sweep absolute inset-0" style={{ WebkitMaskImage: `url(${IMG})`, maskImage: `url(${IMG})` }} />
          </div>
          <img src={IMG} alt="" draggable="false" className="jg-face jg-back absolute inset-0 w-full h-full" />
        </div>
      </div>
    </div>
  );
};

export default BrandEmblem;
