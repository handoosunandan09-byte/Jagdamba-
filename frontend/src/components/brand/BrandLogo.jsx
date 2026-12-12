import React from "react";
import FlatEmblem from "./FlatEmblem";
import Wordmark from "./Wordmark";

// Horizontal logo: emblem + JAGDAMBA (+ optional tagline). For headers and the admin console.
const BrandLogo = ({ height = 32, tagline = false, className = "" }) => (
  <span className={`inline-flex items-center gap-2 ${className}`}>
    <FlatEmblem size={height} simple={height < 40} />
    <span className="flex flex-col items-start leading-none">
      <Wordmark width={height * 3.6} />
      {tagline && <span className="mt-1 text-[9px] tracking-[0.18em] font-semibold text-[#B9A8E0]">SHAKTI · SURAKSHA · SWABHIMAAN</span>}
    </span>
  </span>
);

export default BrandLogo;
