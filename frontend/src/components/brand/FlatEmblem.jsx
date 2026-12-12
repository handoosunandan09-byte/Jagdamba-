import React from "react";

// The Jagdamba logo at small sizes (header, onboarding, admin console). Picks the right-sized file.
const SRC = (px) => `${process.env.PUBLIC_URL || ""}/brand/jagdamba-logo-${px <= 48 ? 128 : px <= 120 ? 256 : 512}.png`;

const FlatEmblem = ({ size = 32, className = "", title = "Jagdamba" }) => (
  <img src={SRC(size)} width={size} height={size} alt={title} draggable="false"
    className={`inline-block shrink-0 select-none object-contain ${className}`} style={{ width: size, height: size }} />
);

export default FlatEmblem;
