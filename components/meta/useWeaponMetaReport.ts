"use client";

import { useEffect, useState } from "react";
import { useUrlParam } from "./useUrlParam";

export type WeaponMetaMatchType = "all" | "official" | "competitive";

export type WeaponMetaReportHeader = {
  patches?: { version: string; startsAt: string }[];
  patchVersion?: string;
  message?: string;
};

export function useWeaponMetaReport<T extends WeaponMetaReportHeader>(matchType: WeaponMetaMatchType, errorMessage: string, includeLoadouts = false) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedPatch, setSelectedPatch] = useUrlParam<string>("patch", "");
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    fetch(`/api/pubg/meta?matchType=${matchType}&include=${includeLoadouts ? "loadouts" : "meta"}${selectedPatch ? `&patch=${encodeURIComponent(selectedPatch)}` : ""}`, { signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || body.success === false) throw new Error(body.message || errorMessage);
        if (!controller.signal.aborted) setData(body);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setData(null);
        setLoadError(error instanceof Error ? error.message : errorMessage);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [matchType, selectedPatch, reload, errorMessage, includeLoadouts]);

  return { data, loading, loadError, selectedPatch, setSelectedPatch, retry: () => setReload(value => value + 1) };
}
