// src/features/requests/hooks/useMySnipeAssets.ts
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/apiClient";
import { config } from "@/config";

export type SnipeAsset = {
  id: number;
  assetTag: string;
  name: string | null;
  serial: string | null;
  model: string | null;
  manufacturer: string | null;
  category: string | null;
  label: string;
};

export type MySnipeAssets = {
  available: boolean;
  assets: SnipeAsset[];
};

export const snipeAssetKeys = {
  mine: ["snipeAssets", "mine"] as const,
};
export function useMySnipeAssets() {
  return useQuery<MySnipeAssets>({
    queryKey: snipeAssetKeys.mine,
    queryFn: () => apiClient.call<MySnipeAssets>("getMySnipeAssets"),
    enabled: !config.USE_MOCK,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}
