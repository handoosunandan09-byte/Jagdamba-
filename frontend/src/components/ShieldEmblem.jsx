import React from "react";
import { Check } from "lucide-react";
import FlatEmblem from "./brand/FlatEmblem";

// Jagdamba emblem with an optional "done" tick (used on the fingerprint setup screen).
const ShieldEmblem = ({ size = 150, check = false, className = "" }) => (
  <div className={`relative ${className}`} style={{ width: size, height: size }}>
    <FlatEmblem size={size} />
    {check && (
      <span className="absolute right-[3%] bottom-[6%] h-[30%] w-[30%] max-h-[46px] max-w-[46px] rounded-full flex items-center justify-center bg-gradient-to-br from-[#F0C66B] to-[#D9A441] shadow-[0_0_0_4px_#17152B,0_0_20px_rgba(217,164,65,0.6)]">
        <Check className="h-1/2 w-1/2 text-[#17152B]" strokeWidth={3} />
      </span>
    )}
  </div>
);

export default ShieldEmblem;
