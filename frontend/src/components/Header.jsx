import React from "react";
import { useUser } from "../context/UserContext";
import FlatEmblem from "./brand/FlatEmblem";
import Wordmark from "./brand/Wordmark";

const Header = ({ onProfile }) => {
  const { profile } = useUser();
  return (
    <header className="flex items-center justify-between px-5 pt-4 pb-2">
      <div className="flex items-center gap-2">
        <FlatEmblem size={38} simple />
        <h1 className="m-0 leading-none"><Wordmark width={128} /></h1>
      </div>
      <button
        className="h-11 w-11 rounded-full border border-[#78BEFF]/30 bg-[#3D7BFF]/20 text-[#EEF4FF] text-[12px] font-semibold flex items-center justify-center hover:bg-[#3D7BFF]/30 transition-colors"
        aria-label="Open profile"
        onClick={onProfile}
      >
        {profile?.initials}
      </button>
    </header>
  );
};

export default Header;
