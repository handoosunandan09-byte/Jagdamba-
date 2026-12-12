import React, { useId } from "react";
import { Check } from "lucide-react";

// Jagdamba logo: navy shield, saffron rim, lotus and a bindu of light (same as the app icon).
const ShieldEmblem = ({ size = 150, check = false, className = "" }) => {
  const id = useId().replace(/:/g, "");
  const h = (size * 232) / 200;
  return (
    <div className={`relative ${className}`} style={{ width: size, height: h }}>
      <svg viewBox="0 0 200 232" width={size} height={h} role="img" aria-label="Jagdamba shield" style={{ filter: "drop-shadow(0 0 18px rgba(255,153,51,0.35))" }}>
        <defs>
          <linearGradient id={`f${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#16295C" /><stop offset="1" stopColor="#070E26" /></linearGradient>
          <linearGradient id={`r${id}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FFE3A3" /><stop offset="0.45" stopColor="#FFB547" /><stop offset="1" stopColor="#FF7A2F" /></linearGradient>
          <linearGradient id={`p${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFD27A" /><stop offset="1" stopColor="#FF6A3D" /></linearGradient>
          <linearGradient id={`q${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFB15C" /><stop offset="1" stopColor="#E5483C" /></linearGradient>
          <radialGradient id={`g${id}`}><stop offset="0" stopColor="#FFFFFF" /><stop offset="0.35" stopColor="#FFE0A0" /><stop offset="1" stopColor="#FF9933" stopOpacity="0" /></radialGradient>
          <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFFFF" stopOpacity="0.22" /><stop offset="1" stopColor="#FFFFFF" stopOpacity="0" /></linearGradient>
        </defs>
        {/* Shield with a lotus (purity, strength) and a bindu of light */}
        <path d="M100 8 L184 36 C186 124 160 186 100 224 C40 186 14 124 16 36 Z" fill={`url(#f${id})`} stroke={`url(#r${id})`} strokeWidth="9" strokeLinejoin="round" />
        <path d="M100 22 L170 45 C170 70 168 90 163 104 C130 92 70 92 37 104 C32 90 30 70 30 45 Z" fill={`url(#s${id})`} />
        <circle cx="100" cy="74" r="20" fill={`url(#g${id})`} />
        <circle cx="100" cy="74" r="6.5" fill="#FFFFFF" />
        <g transform="translate(100 168)">
          <path d="M0 0 C-30 -8 -58 -26 -62 -52 C-36 -50 -12 -36 0 0 Z" fill={`url(#q${id})`} />
          <path d="M0 0 C30 -8 58 -26 62 -52 C36 -50 12 -36 0 0 Z" fill={`url(#q${id})`} />
          <path d="M0 0 C-22 -14 -36 -44 -30 -72 C-12 -60 -2 -36 0 0 Z" fill={`url(#p${id})`} />
          <path d="M0 0 C22 -14 36 -44 30 -72 C12 -60 2 -36 0 0 Z" fill={`url(#p${id})`} />
          <path d="M0 0 C-14 -22 -16 -58 0 -86 C16 -58 14 -22 0 0 Z" fill={`url(#p${id})`} />
          <path d="M-58 6 C-30 16 30 16 58 6" fill="none" stroke={`url(#r${id})`} strokeWidth="5" strokeLinecap="round" />
        </g>
      </svg>
      {check && (
        <span className="absolute right-[3%] bottom-[8%] h-[30%] w-[30%] max-h-[46px] max-w-[46px] rounded-full flex items-center justify-center bg-gradient-to-br from-[#56E6FF] to-[#3D7BFF] shadow-[0_0_0_4px_#0E1B44,0_0_20px_rgba(86,230,255,0.6)]">
          <Check className="h-1/2 w-1/2 text-[#02050F]" strokeWidth={3} />
        </span>
      )}
    </div>
  );
};

export default ShieldEmblem;
