import React, { useId } from "react";
import { WORDMARK as W } from "./wordmarkPath";

// "JAGDAMBA" in metallic gold (outlined letters, so no font download is needed)
const Wordmark = ({ width = 160, className = "", fill }) => {
  const gid = `wm${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const h = W.bottom - W.top;
  return (
    <svg viewBox={`0 ${W.top} ${W.width} ${h}`} width={width} height={(width * h) / W.width} className={className} role="img" aria-label="Jagdamba">
      <defs>
        <linearGradient id={gid} x1="0" y1={W.top} x2="0" y2={W.bottom} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#F6D88A" /><stop offset="0.5" stopColor="#D9A441" /><stop offset="1" stopColor="#A8741F" />
        </linearGradient>
      </defs>
      <path d={W.d} fill={fill || `url(#${gid})`} />
    </svg>
  );
};

export default Wordmark;
