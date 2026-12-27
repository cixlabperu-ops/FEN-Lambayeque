"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Building2,
  Loader2,
  MapPin,
  Navigation,
  Search,
  X,
} from "lucide-react";
import {
  DISTRICTS_LAMBAYEQUE,
  District,
  STREETS_LAMBAYEQUE,
  StreetSearchItem,
} from "@/data/mockGeoData";

interface RemoteGeocodeItem {
  id: string;
  name: string;
  subtitle: string;
  category: string;
  kind: "poi" | "street" | "area";
  districtId: string;
  districtName: string;
  coordinates: [number, number];
  zoom: number;
}

interface DistrictSearchBarProps {
  selectedDistrict: District;
  onSelectDistrict: (district: District) => void;
  onSelectStreet: (street: StreetSearchItem) => void;
  onClearSearch?: () => void;
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const REMOTE_DEBOUNCE_MS = 260;

export default function DistrictSearchBar({
  selectedDistrict,
  onSelectDistrict,
  onSelectStreet,
  onClearSearch,
}: DistrictSearchBarProps) {
  const [query, setQuery] = useState(selectedDistrict.name);
  const [isOpen, setIsOpen] = useState(false);
  const [remoteResults, setRemoteResults] = useState<RemoteGeocodeItem[]>([]);
  const [isSearchingRemote, setIsSearchingRemote] = useState(false);
  const [hasSearchedRemote, setHasSearchedRemote] = useState(false);
  const [userEdited, setUserEdited] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cacheRef = useRef<Map<string, RemoteGeocodeItem[]>>(new Map());

  // Sync displayed name when selected district changes from Bitácora or GPS
  useEffect(() => {
    if (!isOpen && !userEdited) {
      setQuery(selectedDistrict.name);
    }
  }, [selectedDistrict.name, isOpen, userEdited]);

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

  const normalizedQuery = normalizeText(query);
  const isDefaultDistrictText =
    !userEdited && normalizedQuery === normalizeText(selectedDistrict.name);

  // Instant local matches (38 districts + curated streets & SIGRID sectors)
  const { matchedDistricts, matchedStreets } = useMemo(() => {
    if (!normalizedQuery || isDefaultDistrictText) {
      return {
        matchedDistricts: DISTRICTS_LAMBAYEQUE,
        matchedStreets: STREETS_LAMBAYEQUE.slice(0, 4),
      };
    }

    return {
      matchedDistricts: DISTRICTS_LAMBAYEQUE.filter(
        (d) =>
          normalizeText(d.name).includes(normalizedQuery) ||
          normalizeText(d.province).includes(normalizedQuery)
      ),
      matchedStreets: STREETS_LAMBAYEQUE.filter(
        (s) =>
          normalizeText(s.name).includes(normalizedQuery) ||
          normalizeText(s.districtName).includes(normalizedQuery)
      ).slice(0, 5),
    };
  }, [normalizedQuery, isDefaultDistrictText]);

  // Live OpenStreetMap geocoding across all of Lambayeque (debounced + cached)
  useEffect(() => {
    if (!isOpen || !userEdited || normalizedQuery.length < 2) {
      setRemoteResults([]);
      setIsSearchingRemote(false);
      setHasSearchedRemote(false);
      return;
    }

    // Si el texto coincide exactamente con un nombre de distrito completo, no hace falta esperar geocoding externo
    const exactDistrict = DISTRICTS_LAMBAYEQUE.some(
      (d) => normalizeText(d.name) === normalizedQuery
    );
    if (exactDistrict && normalizedQuery.split(" ").length === 1) {
      setRemoteResults([]);
      setIsSearchingRemote(false);
      setHasSearchedRemote(false);
      return;
    }

    const cacheKey = `${normalizedQuery}::${selectedDistrict.id}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setRemoteResults(cached);
      setIsSearchingRemote(false);
      setHasSearchedRemote(true);
      return;
    }

    const controller = new AbortController();
    setIsSearchingRemote(true);

    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: query.trim(),
          lat: String(selectedDistrict.coordinates[1]),
          lng: String(selectedDistrict.coordinates[0]),
        });
        const res = await fetch(`/api/geocode?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as { results?: RemoteGeocodeItem[] };
        const items = Array.isArray(json.results) ? json.results : [];
        cacheRef.current.set(cacheKey, items);
        if (cacheRef.current.size > 40) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest) cacheRef.current.delete(oldest);
        }
        setRemoteResults(items);
        setHasSearchedRemote(true);
      } catch (err) {
        if (!controller.signal.aborted) {
          console.warn("[DistrictSearchBar] Error consultando /api/geocode:", err);
          setRemoteResults([]);
          setHasSearchedRemote(true);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearchingRemote(false);
        }
      }
    }, REMOTE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    isOpen,
    userEdited,
    normalizedQuery,
    query,
    selectedDistrict.id,
    selectedDistrict.coordinates,
  ]);

  // Deduplicate remote results against local matches so nothing repeats
  const dedupedRemoteResults = useMemo(() => {
    if (remoteResults.length === 0) return [];
    const localKeys = new Set<string>();
    for (const d of matchedDistricts) {
      localKeys.add(`${normalizeText(d.name)}::${d.id}`);
    }
    for (const s of matchedStreets) {
      localKeys.add(`${normalizeText(s.name)}::${s.districtId}`);
    }
    return remoteResults.filter(
      (r) => !localKeys.has(`${normalizeText(r.name)}::${r.districtId}`)
    );
  }, [remoteResults, matchedDistricts, matchedStreets]);

  const handleChooseDistrict = (district: District) => {
    setQuery(district.name);
    setUserEdited(false);
    setIsOpen(false);
    inputRef.current?.blur();
    onSelectDistrict(district);
  };

  const handleChooseStreet = (street: StreetSearchItem) => {
    setQuery(street.name);
    setUserEdited(false);
    setIsOpen(false);
    inputRef.current?.blur();
    onSelectStreet(street);
  };

  const handleChooseRemote = (item: RemoteGeocodeItem) => {
    handleChooseStreet({
      id: item.id,
      name: item.name,
      subtitle: item.subtitle,
      districtId: item.districtId,
      districtName: item.districtName,
      coordinates: item.coordinates,
      zoom: item.zoom,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === "Enter" && isOpen) {
      e.preventDefault();
      if (dedupedRemoteResults.length > 0 && matchedDistricts.length === 0) {
        handleChooseRemote(dedupedRemoteResults[0]);
      } else if (matchedDistricts.length > 0 && userEdited) {
        handleChooseDistrict(matchedDistricts[0]);
      } else if (dedupedRemoteResults.length > 0) {
        handleChooseRemote(dedupedRemoteResults[0]);
      } else if (matchedStreets.length > 0) {
        handleChooseStreet(matchedStreets[0]);
      }
    }
  };

  const totalMatches =
    matchedDistricts.length +
    matchedStreets.length +
    dedupedRemoteResults.length;

  return (
    <div ref={containerRef} className="relative w-full max-w-[400px] mx-auto">
      {/* Liquid Glass Top Search Pill */}
      <div className="liquid-glass rounded-full h-[46px] pl-5 pr-3.5 flex items-center gap-2 transition-shadow duration-200 focus-within:ring-2 focus-within:ring-white/90">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onFocus={() => {
            setIsOpen(true);
            if (!userEdited) {
              inputRef.current?.select();
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setUserEdited(true);
            setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Buscar distrito, calle o lugar..."
          aria-label="Buscar distrito, calle o lugar en Lambayeque"
          className="w-full bg-transparent text-[16px] font-semibold text-slate-900 placeholder:text-slate-500 outline-none select-text tracking-tight"
        />

        {isOpen && query.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setUserEdited(true);
              setRemoteResults([]);
              setHasSearchedRemote(false);
              onClearSearch?.();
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
          {isSearchingRemote ? (
            <Loader2
              className="w-[18px] h-[18px] animate-spin text-cyan-800"
              strokeWidth={2.3}
            />
          ) : (
            <Search className="w-[19px] h-[19px]" strokeWidth={2.1} />
          )}
        </button>
      </div>

      {/* Live dropdown for Districts, Places/Addresses (OSM) & Streets */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
            className="liquid-glass-card mt-2 rounded-[26px] overflow-hidden max-h-[340px] overflow-y-auto p-2"
          >
            {totalMatches === 0 && isSearchingRemote ? (
              <div className="px-4 py-6 flex items-center justify-center gap-2 text-sm text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-cyan-700" />
                <span>Buscando en toda la región Lambayeque...</span>
              </div>
            ) : totalMatches === 0 ? (
              <div className="px-4 py-6 text-center space-y-1">
                <p className="text-sm font-medium text-slate-700">
                  No se encontraron resultados para &ldquo;{query}&rdquo;
                </p>
                <p className="text-[11.5px] text-slate-500">
                  Prueba con el nombre de una calle, urbanización, lugar o distrito de Lambayeque.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {/* 1. Resultados en vivo de calles, urbanizaciones y lugares de toda la región Lambayeque */}
                {dedupedRemoteResults.length > 0 && (
                  <div>
                    <div className="px-3 pt-1 pb-1 flex items-center justify-between">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Lugares y direcciones
                      </p>
                      {isSearchingRemote && (
                        <Loader2 className="w-3 h-3 animate-spin text-cyan-700" />
                      )}
                    </div>
                    <ul
                      role="listbox"
                      aria-label="Lugares y direcciones en Lambayeque"
                    >
                      {dedupedRemoteResults.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => handleChooseRemote(item)}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[16px] text-left hover:bg-white/60 liquid-press"
                          >
                            <span className="w-7 h-7 rounded-full bg-cyan-500/15 border border-cyan-600/20 flex items-center justify-center text-cyan-800 shrink-0">
                              {item.kind === "street" ? (
                                <Navigation
                                  className="w-3.5 h-3.5"
                                  strokeWidth={2}
                                />
                              ) : item.kind === "poi" ? (
                                <Building2
                                  className="w-3.5 h-3.5"
                                  strokeWidth={2}
                                />
                              ) : (
                                <MapPin
                                  className="w-3.5 h-3.5"
                                  strokeWidth={2}
                                />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-[13.5px] font-semibold text-slate-900 truncate">
                                {item.name}
                              </p>
                              <p className="text-[11.5px] text-slate-500 truncate">
                                {item.subtitle}
                              </p>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* 2. Distritos */}
                {matchedDistricts.length > 0 && (
                  <div
                    className={
                      dedupedRemoteResults.length > 0
                        ? "border-t border-slate-900/5 pt-1.5"
                        : ""
                    }
                  >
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
                                  <MapPin
                                    className="w-3.5 h-3.5"
                                    strokeWidth={2}
                                  />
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

                {/* 3. Calles principales y sectores críticos locales */}
                {matchedStreets.length > 0 && (
                  <div className="border-t border-slate-900/5 pt-1.5">
                    <p className="px-3 pt-1 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Calles y sectores destacados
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
                              <Navigation
                                className="w-3.5 h-3.5"
                                strokeWidth={2}
                              />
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

                {isSearchingRemote &&
                  dedupedRemoteResults.length === 0 &&
                  userEdited &&
                  normalizedQuery.length >= 2 && (
                    <div className="border-t border-slate-900/5 px-3 py-2 flex items-center gap-2 text-[11.5px] text-slate-500">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-700 shrink-0" />
                      <span>Buscando más calles y lugares en Lambayeque...</span>
                    </div>
                  )}

                {hasSearchedRemote &&
                  !isSearchingRemote &&
                  dedupedRemoteResults.length > 0 && (
                    <p className="px-3 pt-1 pb-0.5 text-[10px] text-slate-400 text-right">
                      Direcciones vía OpenStreetMap · Lambayeque
                    </p>
                  )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
