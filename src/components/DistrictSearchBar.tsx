"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MapPin, Navigation, Search, X } from "lucide-react";
import {
  DISTRICTS_LAMBAYEQUE,
  District,
  STREETS_LAMBAYEQUE,
  StreetSearchItem,
} from "@/data/mockGeoData";

interface DistrictSearchBarProps {
  selectedDistrict: District;
  onSelectDistrict: (district: District) => void;
  onSelectStreet: (street: StreetSearchItem) => void;
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export default function DistrictSearchBar({
  selectedDistrict,
  onSelectDistrict,
  onSelectStreet,
}: DistrictSearchBarProps) {
  const [query, setQuery] = useState(selectedDistrict.name);
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Sync displayed name when selected district changes from Bitácora or GPS
  useEffect(() => {
    if (!isOpen) {
      setQuery(selectedDistrict.name);
    }
  }, [selectedDistrict.name, isOpen]);

  useEffect(() => {
    const handleOutside = (e: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => document.removeEventListener("pointerdown", handleOutside);
  }, []);

  const { matchedDistricts, matchedStreets } = useMemo(() => {
    const q = normalizeText(query.trim());
    if (!q || q === normalizeText(selectedDistrict.name)) {
      return {
        matchedDistricts: DISTRICTS_LAMBAYEQUE,
        matchedStreets: STREETS_LAMBAYEQUE.slice(0, 4),
      };
    }

    return {
      matchedDistricts: DISTRICTS_LAMBAYEQUE.filter(
        (d) =>
          normalizeText(d.name).includes(q) ||
          normalizeText(d.province).includes(q)
      ),
      matchedStreets: STREETS_LAMBAYEQUE.filter(
        (s) =>
          normalizeText(s.name).includes(q) ||
          normalizeText(s.districtName).includes(q)
      ),
    };
  }, [query, selectedDistrict.name]);

  const handleChooseDistrict = (district: District) => {
    setQuery(district.name);
    setIsOpen(false);
    inputRef.current?.blur();
    onSelectDistrict(district);
  };

  const handleChooseStreet = (street: StreetSearchItem) => {
    setQuery(street.name);
    setIsOpen(false);
    inputRef.current?.blur();
    onSelectStreet(street);
  };

  return (
    <div ref={containerRef} className="relative w-full max-w-[400px] mx-auto">
      {/* Liquid Glass Top Search Pill (matches Mockup 1: text left, search icon right) */}
      <div className="liquid-glass rounded-full h-[46px] pl-5 pr-3.5 flex items-center gap-2 transition-shadow duration-200 focus-within:ring-2 focus-within:ring-white/90">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          placeholder="Buscar distrito o calle..."
          aria-label="Buscar distrito o calle en Lambayeque"
          className="w-full bg-transparent text-[15.5px] font-semibold text-slate-900 placeholder:text-slate-500 outline-none select-text tracking-tight"
        />

        {isOpen && query.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label="Limpiar búsqueda"
            className="w-6 h-6 rounded-full bg-slate-900/10 hover:bg-slate-900/15 flex items-center justify-center text-slate-700 liquid-press shrink-0"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2.2} />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setIsOpen((prev) => !prev);
            inputRef.current?.focus();
          }}
          aria-label="Buscar"
          className="w-8 h-8 rounded-full flex items-center justify-center text-slate-800 hover:bg-white/40 liquid-press shrink-0"
        >
          <Search className="w-[19px] h-[19px]" strokeWidth={2.1} />
        </button>
      </div>

      {/* Live dropdown for Districts & Streets */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
            className="liquid-glass-card mt-2 rounded-[26px] overflow-hidden max-h-[320px] overflow-y-auto p-2"
          >
            {matchedDistricts.length === 0 && matchedStreets.length === 0 ? (
              <div className="px-4 py-6 text-center text-sm text-slate-600">
                No se encontraron resultados para &ldquo;{query}&rdquo;
              </div>
            ) : (
              <div className="space-y-2">
                {matchedDistricts.length > 0 && (
                  <div>
                    <p className="px-3 pt-1 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Distritos
                    </p>
                    <ul role="listbox" aria-label="Distritos de Lambayeque">
                      {matchedDistricts.map((district) => {
                        const isActive = selectedDistrict.id === district.id;
                        return (
                          <li key={district.id}>
                            <button
                              type="button"
                              onClick={() => handleChooseDistrict(district)}
                              className={`w-full flex items-center justify-between px-3 py-2 rounded-[16px] text-left liquid-press ${
                                isActive
                                  ? "bg-cyan-400/20 text-slate-900"
                                  : "hover:bg-white/55 text-slate-900"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                                    isActive
                                      ? "bg-cyan-500 text-white shadow-xs"
                                      : "bg-white/75 text-slate-700 border border-white/80"
                                  }`}
                                >
                                  <MapPin className="w-3.5 h-3.5" strokeWidth={2} />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-[14px] font-semibold text-slate-900 truncate">
                                    {district.name}
                                  </p>
                                  <p className="text-[11.5px] text-slate-500 truncate">
                                    Prov. {district.province}
                                  </p>
                                </div>
                              </div>
                              {isActive && (
                                <span className="text-[10.5px] font-bold text-cyan-800 bg-cyan-400/25 px-2 py-0.5 rounded-full shrink-0">
                                  Actual
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {matchedStreets.length > 0 && (
                  <div className="border-t border-slate-900/5 pt-1.5">
                    <p className="px-3 pt-1 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Calles y Avenidas
                    </p>
                    <ul role="listbox" aria-label="Calles de Lambayeque">
                      {matchedStreets.map((street) => (
                        <li key={street.id}>
                          <button
                            type="button"
                            onClick={() => handleChooseStreet(street)}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[16px] text-left hover:bg-white/55 liquid-press"
                          >
                            <span className="w-7 h-7 rounded-full bg-white/75 border border-white/80 flex items-center justify-center text-slate-600 shrink-0">
                              <Navigation className="w-3.5 h-3.5" strokeWidth={2} />
                            </span>
                            <div className="min-w-0">
                              <p className="text-[13.5px] font-semibold text-slate-900 truncate">
                                {street.name}
                              </p>
                              <p className="text-[11.5px] text-slate-500 truncate">
                                {street.districtName}
                              </p>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
